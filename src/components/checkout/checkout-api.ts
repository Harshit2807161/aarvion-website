/**
 * Browser client for the checkout routes: `GET /api/checkout`, `POST /api/account/addresses`,
 * `POST /api/orders`, `POST /api/payments/verify` and `POST /api/orders/[number]/pay`. It talks to
 * the HTTP contracts and imports the server's types with `import type`. Nothing here throws: a
 * transport failure, a 15 s timeout, a non-JSON body, a 200 that lacks its shape, a 5xx other than
 * the 503 the order routes name, or an error code that is not a plain token all become
 * `{ ok: false, error: "network" }`. A refusal keeps the server's code; a 409 that carries the
 * fresh priced cart (`cart_changed`, `price_changed`) returns it with its `cartRev`. Nothing is
 * logged: addresses, order numbers and payment ids are the customer's.
 *
 * Retries belong to the caller (O17). A timeout or lost reply during `placeOrder` is `network`
 * and cannot say whether the order was placed (a 201 may have been lost): the caller replays with
 * the same idempotency key, and the server answers 200 with the first order. The same key also
 * retries a 503 `gateway_unavailable`; each of those retries counts toward the 20 placements an
 * hour. Only a JSON body's `retryAfterSec` is read, never a `Retry-After` header, so a 429 or 503
 * from a proxy or the edge, with no JSON body, is `network`.
 */
import type { AddressInput, AddressView } from "@/server/account/addresses";
import type { CartView } from "@/server/cart/service";
import type { CartTotals } from "@/server/catalogue/cart-totals";
import type { CheckoutView } from "@/server/orders/checkout";
import type { GatewayHandoff, PlaceOrderInput } from "@/server/orders/place";
import type { OrderView } from "@/server/orders/view";

/** The refusal every call can return; `error` is the server's code, `unauthenticated`, `rate_limited` or `network`. */
export type CheckoutFailure = {
  ok: false;
  error: string;
  cart?: CartView;
  cartRev?: number;
  /** That cart's totals if paid online; sent only while online payment is on. */
  prepaidTotals?: CartTotals;
  retryAfterSec?: number;
  /** `earlier_order_paid`: the order that was just found paid. */
  orderNumber?: string;
};
export type VerifyBody = {
  number: string;
  gatewayOrderId: string;
  paymentId: string;
  signature: string;
};

const REQUEST_TIMEOUT_MS = 15_000;
const CODE = /^[a-z][a-z_]{0,39}$/;
const ORDER_NUMBER = /^AAR-\d{4}-\d{5,}$/;
const NETWORK: CheckoutFailure = { ok: false, error: "network" };

type Reply = { status: number; body: Record<string, unknown> | null } | null;

function timeoutSignal(ms: number): { signal: AbortSignal; clear: () => void } {
  if (typeof AbortSignal.timeout === "function") {
    return { signal: AbortSignal.timeout(ms), clear: () => {} };
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  return { signal: ctl.signal, clear: () => clearTimeout(timer) };
}

async function call(path: string, method: string, payload?: unknown): Promise<Reply> {
  const { signal, clear } = timeoutSignal(REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      signal,
      headers: payload === undefined ? undefined : { "Content-Type": "application/json" },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    let body: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = await res.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch {
      body = null;
    }
    return { status: res.status, body };
  } catch {
    return null;
  } finally {
    clear();
  }
}

export const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

export function asCart(v: unknown): CartView | undefined {
  if (!isObject(v) || !Array.isArray(v.lines) || !isObject(v.totals)) return undefined;
  return v as unknown as CartView;
}

/** The refusal a non-success reply stands for. */
function failure(r: NonNullable<Reply>): CheckoutFailure {
  const b = r.body;
  if (r.status === 401) return { ok: false, error: "unauthenticated" };
  const known = r.status === 503 || (r.status >= 400 && r.status < 500);
  const code = b?.error;
  if (!known || typeof code !== "string" || !CODE.test(code)) return NETWORK;
  const cart = asCart(b?.cart);
  return {
    ok: false,
    error: code,
    ...(cart ? { cart } : {}),
    ...(cart && typeof b?.cartRev === "number" ? { cartRev: b.cartRev } : {}),
    ...(cart && isObject(b?.prepaidTotals)
      ? { prepaidTotals: b.prepaidTotals as unknown as CartTotals }
      : {}),
    ...(typeof b?.retryAfterSec === "number" ? { retryAfterSec: b.retryAfterSec } : {}),
    ...(typeof b?.orderNumber === "string" && ORDER_NUMBER.test(b.orderNumber)
      ? { orderNumber: b.orderNumber }
      : {}),
  };
}

/** Runs a call; `ok` maps a 2xx body to the success value, or undefined when it lacks its shape. */
export async function run<T extends object>(
  path: string,
  method: string,
  payload: unknown,
  ok: (status: number, body: Record<string, unknown>) => T | undefined,
): Promise<({ ok: true } & T) | CheckoutFailure> {
  const r = await call(path, method, payload);
  if (!r) return NETWORK;
  if (r.status >= 200 && r.status < 300) {
    const value = r.body && ok(r.status, r.body);
    return value ? { ok: true, ...value } : NETWORK;
  }
  return failure(r);
}

/** The checkout page's model: the priced cart, addresses, prescriptions and payment options. */
export const getCheckout = () =>
  run("/api/checkout", "GET", undefined, (_s, b) =>
    asCart(b.cart) &&
    typeof b.cartRev === "number" &&
    Array.isArray(b.addresses) &&
    isObject(b.rx) &&
    isObject(b.payment)
      ? { view: b as unknown as CheckoutView }
      : undefined,
  );

/** Saves an address (at most 10 per customer; `address_limit` beyond that). */
export const addAddress = (input: AddressInput) =>
  run("/api/account/addresses", "POST", input, (_s, b) =>
    isObject(b.address) && Array.isArray(b.addresses)
      ? { address: b.address as unknown as AddressView, addresses: b.addresses as AddressView[] }
      : undefined,
  );

/** Places the order; 200 is a replay of the same idempotency key. `payment` is the prepaid handoff. */
export const placeOrder = (input: PlaceOrderInput) =>
  run("/api/orders", "POST", input, (status, b) =>
    isObject(b.order)
      ? {
          order: b.order as unknown as OrderView,
          payment: (isObject(b.payment) ? b.payment : null) as GatewayHandoff | null,
          replay: status === 200,
        }
      : undefined,
  );

/** Reports a Checkout.js success to the server, which re-checks the signature and the payment. */
export const verifyPayment = (body: VerifyBody) =>
  run("/api/payments/verify", "POST", body, (_s, b) =>
    isObject(b.order) ? { order: b.order as unknown as OrderView } : undefined,
  );

/** The gateway handoff of a prepaid order still awaiting payment. */
export const payOrder = (number: string) =>
  run(`/api/orders/${encodeURIComponent(number)}/pay`, "POST", {}, (_s, b) =>
    typeof b.gatewayOrderId === "string" ? { payment: b as unknown as GatewayHandoff } : undefined,
  );
