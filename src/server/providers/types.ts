import type { SmsTemplate } from "../notifications/rules.ts";

/**
 * Sends one DLT SMS. `to` is `+91XXXXXXXXXX`; `templateId` is the logical template (the adapter
 * maps it to the provider's id) and `vars` are its named variables. Failures throw a
 * `ProviderError` (provider-error.ts) carrying a code, never the body.
 */
export interface SmsProvider {
  readonly kind: "mock" | "msg91" | "none";
  send(msg: {
    to: string;
    templateId: SmsTemplate;
    vars: Record<string, string>;
  }): Promise<{ providerMessageId: string }>;
}

/** Sends one email. `idempotencyKey` lets a retried send be deduped by the provider. */
export interface EmailProvider {
  readonly kind: "mock" | "resend";
  /** True for Resend sending from its `resend.dev` test sender, which production refuses. */
  readonly testSender?: boolean;
  send(msg: {
    to: string;
    subject: string;
    html: string;
    text: string;
    idempotencyKey?: string;
  }): Promise<{ providerMessageId: string }>;
}

export type GatewayPayment = {
  id: string;
  orderId: string;
  amountPaise: number;
  /** Money already refunded, in paise; a payment with any refund is not paid (`isPaid`). */
  amountRefundedPaise: number;
  status: "created" | "authorized" | "captured" | "refunded" | "failed";
};

export type GatewayRefund = { refundId: string; status: "pending" | "processed" | "failed" };

/**
 * Every gateway failure carries one of these codes and nothing else (no body, key or signature).
 * `auth` is our own configuration fault (the gateway refused our keys), never the payment's.
 */
export class GatewayError extends Error {
  constructor(
    readonly code: "unavailable" | "not_found" | "rejected" | "payments_disabled" | "auth",
  ) {
    super(code);
    this.name = "GatewayError";
  }
}

/**
 * The payment gateway. The fake (`fake-payments.ts`) and the Razorpay adapter both pass the shared
 * contract suite in `tests/helpers/payment-contract.ts`. Signature checks never throw: a wrong,
 * short or non-hex signature is `false`.
 */
export interface PaymentGateway {
  readonly kind: "fake" | "razorpay" | "none";
  /** The key id the browser checkout needs; `"fake"` for the fake, `null` when there is none. */
  readonly publicKeyId: string | null;
  createOrder(i: {
    amountPaise: number;
    receipt: string;
    notes: Record<string, string>;
  }): Promise<{ gatewayOrderId: string; amountPaise: number }>;
  fetchPayment(id: string): Promise<GatewayPayment>;
  fetchOrderPayments(gatewayOrderId: string): Promise<GatewayPayment[]>;
  verifyPaymentSignature(i: { orderId: string; paymentId: string; signature: string }): boolean;
  /** `rawBody` must be the exact bytes received, never re-serialised JSON. */
  verifyWebhookSignature(rawBody: string, signature: string): boolean;
  /** Idempotent per `(paymentId, receipt)`: a repeat returns the first refund. */
  refund(i: { paymentId: string; amountPaise: number; receipt: string }): Promise<GatewayRefund>;
  fetchRefund(paymentId: string, refundId: string): Promise<GatewayRefund>;
}

/**
 * Private file storage. Every provider checks keys with `assertSafeKey` and content types with
 * `assertStoredType` (file-keys.ts). `put` never overwrites: an existing key throws
 * `FileExistsError`. `get` returns null for a missing file and throws `FileTooLargeError` over
 * `maxBytes` (default `DEFAULT_MAX_READ_BYTES`, 8 MiB).
 */
export interface FileStore {
  readonly kind: "memory" | "local" | "blob";
  put(path: string, body: Uint8Array, contentType: string): Promise<void>;
  get(
    path: string,
    opts?: { maxBytes?: number },
  ): Promise<{ body: Uint8Array; contentType: string } | null>;
  delete(path: string): Promise<void>;
  /**
   * One page of the keys under `prefix` (exactly `rx/` or `rx-staging/`, `assertListPrefix`)
   * with their upload time, for the prescription file sweep. Pass the returned `cursor` to get
   * the next page; a null `cursor` means the end. `limit` is 1 to 1000 (`assertListLimit`).
   * Memory and local return keys in sorted order; Blob returns its own order.
   */
  list(
    prefix: FileListPrefix,
    opts: { cursor: string | null; limit: number },
  ): Promise<FileListPage>;
}

export type FileListPrefix = "rx/" | "rx-staging/";
export type FileListPage = { items: { key: string; uploadedAt: Date }[]; cursor: string | null };

/** What an ID token says, once every check has passed. */
export type GoogleIdentity = {
  /** Google's permanent id of the account: the identity. The email can change. */
  sub: string;
  email: string | null;
  emailVerified: boolean;
  /** The Workspace domain (`hd`), for an account an organisation manages. */
  hostedDomain: string | null;
  name: string | null;
};

export type GoogleProvider = {
  readonly kind: "google" | "fake";
  authorizationUrl(i: {
    state: string;
    nonce: string;
    codeChallenge: string;
    redirectUri: string;
  }): string;
  /** Exchanges the code and checks the ID token. Throws on any failure; keeps no Google token. */
  exchange(i: {
    code: string;
    codeVerifier: string;
    nonce: string;
    redirectUri: string;
    now: Date;
  }): Promise<GoogleIdentity>;
};

export type Deps = {
  /** Null while Google sign-in is off (`googleSignInOffered`). */
  google: GoogleProvider | null;
  sms: SmsProvider;
  email: EmailProvider;
  payments: PaymentGateway;
  files: FileStore;
  now: () => Date;
};
