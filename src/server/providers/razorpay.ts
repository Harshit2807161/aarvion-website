import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { EnvError, type Env } from "../env.ts";
import {
  GatewayError,
  type GatewayPayment,
  type GatewayRefund,
  type PaymentGateway,
} from "./types.ts";

const BASE_URL = "https://api.razorpay.com/v1";
const TIMEOUT_MS = 10_000;
const PATH_ID = /^[A-Za-z0-9_]{1,64}$/;
const HEX_64 = /^[0-9a-f]{64}$/;

const paymentSchema = z.object({
  id: z.string(),
  order_id: z.string(),
  amount: z.number().int(),
  currency: z.literal("INR"),
  amount_refunded: z.number().int().nonnegative(),
  status: z.enum(["created", "authorized", "captured", "refunded", "failed"]),
});
const refundSchema = z.object({
  id: z.string(),
  // Read and compared, not trusted to the URL's scoping (D24 Minor 7): a refund of another
  // payment must never settle this one.
  payment_id: z.string(),
  receipt: z.string().nullish(),
  status: z.enum(["pending", "processed", "failed"]),
});
const orderSchema = z.object({ id: z.string(), amount: z.number().int() });
const errorSchema = z.object({
  error: z.object({ code: z.literal("BAD_REQUEST_ERROR"), description: z.string().optional() }),
});
const collection = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item) });

type RazorpayEnv = Pick<Env, "RAZORPAY_KEY_ID" | "RAZORPAY_KEY_SECRET" | "RAZORPAY_WEBHOOK_SECRET">;

const hmacHex = (secret: string, message: string) =>
  createHmac("sha256", secret).update(message).digest("hex");

/** Lowercase 64-hex only, then a constant-time compare. Never throws. */
function matches(expectedHex: string, given: string): boolean {
  if (!HEX_64.test(given)) return false;
  return timingSafeEqual(Buffer.from(expectedHex, "hex"), Buffer.from(given, "hex"));
}

/** Path segments come from our own ids but are checked anyway: `../x` must never reach a URL. */
function id(value: string): string {
  if (!PATH_ID.test(value)) throw new GatewayError("rejected");
  return value;
}

/**
 * Razorpay answers an unknown id with 400 BAD_REQUEST_ERROR "The id provided does not exist". Only
 * that code and phrase are read, nothing else from the body is kept; any other 400 stays `rejected`.
 */
async function unknownId(res: Response): Promise<boolean> {
  if (res.status !== 400) return false;
  try {
    const parsed = errorSchema.safeParse(await res.json());
    return parsed.success && /does not exist/i.test(parsed.data.error.description ?? "");
  } catch {
    return false;
  }
}

function failureFor(status: number, idUnknown = false): GatewayError {
  if (status === 404 || idUnknown) return new GatewayError("not_found");
  if (status === 429 || status >= 500) return new GatewayError("unavailable");
  // Our keys were refused: a configuration fault, which must never be read as the payment's.
  if (status === 401 || status === 403) return new GatewayError("auth");
  return new GatewayError("rejected"); // 400 and the rest of the 4xx
}

const toPayment = (p: z.infer<typeof paymentSchema>): GatewayPayment => ({
  id: p.id,
  orderId: p.order_id,
  amountPaise: p.amount,
  amountRefundedPaise: p.amount_refunded,
  status: p.status,
});
const toRefund = (r: z.infer<typeof refundSchema>): GatewayRefund => ({
  refundId: r.id,
  status: r.status,
});

/**
 * The Razorpay gateway over plain `fetch` (no SDK). Reads its keys from `env` when called, never
 * at import. Failures surface only as a `GatewayError` code: no body, key, signature or card data
 * is logged or carried. Each request has its own 10 s timeout, body included.
 */
export function createRazorpay(env: RazorpayEnv): PaymentGateway {
  const keyId = requireEnvValue(env, "RAZORPAY_KEY_ID");
  const keySecret = requireEnvValue(env, "RAZORPAY_KEY_SECRET");
  const webhookSecret = requireEnvValue(env, "RAZORPAY_WEBHOOK_SECRET");
  const authorization = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`;

  async function call<S extends z.ZodType>(
    method: "GET" | "POST",
    path: string,
    schema: S,
    body?: unknown,
  ): Promise<z.infer<S>> {
    // A timer, not AbortSignal.timeout: the same 10 s, but tests can drive it with fake timers.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${BASE_URL}${path}`, {
        method,
        headers: {
          authorization,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        cache: "no-store",
      });
      if (!res.ok) throw failureFor(res.status, await unknownId(res));
      const parsed = schema.safeParse(await res.json());
      if (!parsed.success) throw new GatewayError("unavailable");
      return parsed.data;
    } catch (e) {
      // Network failure, abort or unreadable body: nothing from the cause is kept.
      throw e instanceof GatewayError ? e : new GatewayError("unavailable");
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    kind: "razorpay",
    publicKeyId: keyId,

    async createOrder(i) {
      if (!Number.isSafeInteger(i.amountPaise) || i.amountPaise <= 0) {
        throw new GatewayError("rejected");
      }
      const order = await call("POST", "/orders", orderSchema, {
        amount: i.amountPaise,
        currency: "INR",
        receipt: i.receipt,
        notes: i.notes,
      });
      return { gatewayOrderId: order.id, amountPaise: order.amount };
    },

    async fetchPayment(paymentId) {
      return toPayment(await call("GET", `/payments/${id(paymentId)}`, paymentSchema));
    },

    async fetchOrderPayments(gatewayOrderId) {
      const list = await call(
        "GET",
        `/orders/${id(gatewayOrderId)}/payments`,
        collection(paymentSchema),
      );
      return list.items.map(toPayment);
    },

    verifyPaymentSignature({ orderId, paymentId, signature }) {
      return matches(hmacHex(keySecret, `${orderId}|${paymentId}`), signature);
    },

    verifyWebhookSignature(rawBody, signature) {
      return matches(hmacHex(webhookSecret, rawBody), signature);
    },

    async refund({ paymentId, amountPaise, receipt }) {
      const path = `/payments/${id(paymentId)}`;
      if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
        throw new GatewayError("rejected");
      }
      // Razorpay has no idempotency key for refunds: a repeat must find the first one by receipt.
      // A refund that `failed` does not answer the repeat (the cron retries it), so the retry goes
      // out under `<receipt>_2`, `_3` and so on, and still belongs to the same order.
      const existing = await call("GET", `${path}/refunds?count=100`, collection(refundSchema));
      for (let attempt = 1; ; attempt++) {
        const candidate = attempt === 1 ? receipt : `${receipt}_${attempt}`;
        const found = existing.items.find(
          (r) => r.receipt === candidate && r.payment_id === paymentId,
        );
        if (found && found.status !== "failed") return toRefund(found);
        if (!found) {
          return toRefund(
            await call("POST", `${path}/refund`, refundSchema, {
              amount: amountPaise,
              receipt: candidate,
              speed: "normal",
            }),
          );
        }
      }
    },

    async fetchRefund(paymentId, refundId) {
      const refund = await call(
        "GET",
        `/payments/${id(paymentId)}/refunds/${id(refundId)}`,
        refundSchema,
      );
      if (refund.payment_id !== paymentId) throw new GatewayError("not_found");
      return toRefund(refund);
    },
  };
}

function requireEnvValue<K extends keyof RazorpayEnv>(env: RazorpayEnv, key: K): string {
  const value = env[key];
  if (!value) throw new EnvError(`Missing required environment variable ${key}`);
  return value;
}
