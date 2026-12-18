/**
 * The data inventory (H10): every collection the store writes, whether it holds personal data,
 * and how long it is kept. It drives the privacy page's retention list (once the owner approves
 * the periods) and is checked against the index registry, so a new collection cannot ship
 * unclassified (`inventory.test.ts`).
 *
 * Pure on purpose: no database import, so the audit and cart index registrations and the privacy
 * page can all import it. Every period below is a Business value, provisional until the owner's
 * lawyer confirms it (gates G8 and G9); a changed TTL needs a new index name (docs/decisions/db.md).
 */

const YEAR_SEC = 31_557_600; // 365.25 days
const DAY_SEC = 86_400;

/** An audit row expires 8 years after `at` (tax and dispensing records are kept that long). */
export const AUDIT_TTL_SEC = 8 * YEAR_SEC; // 252,460,800
/** A cart nobody changed for 180 days expires. */
export const CART_TTL_SEC = 180 * DAY_SEC; // 15,552,000
/** A closed deletion request is kept 3 years as proof that it was handled. */
export const PRIVACY_REQUEST_TTL_SEC = 3 * YEAR_SEC; // 94,672,800
/** A reviewed prescription no order references is deleted 2 years after it was uploaded. */
export const RX_RETENTION_MS = 2 * YEAR_SEC * 1000; // 63,115,200,000
/**
 * A bulk-order enquiry is deleted this many days after it was sent (owner to confirm; B1). Each
 * enquiry stores its own `expiresAt`, so a change applies to new enquiries without a new index.
 */
export const ENQUIRY_RETENTION_DAYS = 180;
export const ENQUIRY_TTL_MS = ENQUIRY_RETENTION_DAYS * DAY_SEC * 1000; // 15,552,000,000

/**
 * Whether the privacy page may state the periods. False until the owner approves them (gate G8);
 * flipping it also bumps `POLICY_VERSION`, because the policy then changes in substance.
 */
export const RETENTION_NOTICE_APPROVED: boolean = false;

export type Retention =
  /** MongoDB expires the document: `index` names the TTL index, `seconds` its `expireAfterSeconds`
   * (0 when each document carries its own absolute `expiresAt`). */
  | { kind: "ttl"; index: string; seconds: number }
  /** A scheduled job deletes it (`retention.ts`); `ms` is the age it waits for. */
  | { kind: "job"; job: "prescriptions"; ms: number }
  /** Not deleted by time. `account`: until the customer asks (the erase). `legal_record`: other law
   * requires it. `not_personal`: nothing about a person. */
  | { kind: "kept"; why: "account" | "legal_record" | "not_personal" };

export type InventoryEntry = {
  collection: string;
  personal: boolean;
  retention: Retention;
  /** The plain-English line the privacy page shows once approved. */
  notice: string;
  /** Exists only in development and Preview; the privacy page skips it. */
  devOnly?: true;
};

export const PERSONAL_DATA: readonly InventoryEntry[] = [
  {
    collection: "users",
    personal: true,
    retention: { kind: "kept", why: "account" },
    notice:
      "Your account (your name, the number or email you sign in with, your saved addresses and your consents) is kept until you ask us to delete your account.",
  },
  {
    collection: "sessions",
    personal: true,
    retention: { kind: "ttl", index: "expiresAt_ttl", seconds: 0 },
    notice: "Sign-in sessions are deleted automatically when they expire.",
  },
  {
    collection: "otp_challenges",
    personal: true,
    retention: { kind: "ttl", index: "expiresAt_ttl", seconds: 0 },
    notice:
      "One-time sign-in codes are kept only in scrambled form, and are deleted shortly after they expire (5 minutes).",
  },
  {
    collection: "rate_limits",
    personal: true,
    retention: { kind: "ttl", index: "expiresAt_ttl", seconds: 0 },
    notice:
      "Counters that limit repeated sign-in attempts are deleted automatically when their time window ends.",
  },
  {
    collection: "prescriptions",
    personal: true,
    retention: { kind: "job", job: "prescriptions", ms: RX_RETENTION_MS },
    notice:
      "A prescription we have reviewed is deleted, with its file, 2 years after you upload it, unless an order of yours uses it: we keep those as our dispensing record. An approved prescription that is still valid is kept until it expires, even after 2 years. A prescription still waiting for review is not deleted.",
  },
  {
    collection: "rx_staging",
    personal: true,
    retention: { kind: "ttl", index: "expiresAt_ttl", seconds: 0 },
    notice: "A prescription upload you do not finish is deleted within about 2 hours.",
  },
  {
    collection: "orders",
    personal: true,
    retention: { kind: "kept", why: "legal_record" },
    notice:
      "Your orders, with the items, the totals and the delivery address on each, are kept as our sale record, as tax and pharmacy law require, even if you delete your account.",
  },
  {
    collection: "carts",
    personal: true,
    retention: { kind: "ttl", index: "updatedAt_ttl", seconds: CART_TTL_SEC },
    notice: "A cart you have not changed for 180 days is deleted.",
  },
  {
    collection: "notifications",
    personal: true,
    retention: { kind: "ttl", index: "expiresAt_ttl", seconds: 0 },
    notice: "The order messages we send you by SMS and email are deleted after 90 days.",
  },
  {
    collection: "audit_logs",
    personal: true,
    retention: { kind: "ttl", index: "at_ttl", seconds: AUDIT_TTL_SEC },
    notice:
      "A log of what happened to your account and orders (with ids, never the contents of a prescription or a message) is kept for 8 years, also after you delete your account.",
  },
  {
    collection: "privacy_requests",
    personal: true,
    retention: { kind: "ttl", index: "closedAt_ttl", seconds: PRIVACY_REQUEST_TTL_SEC },
    notice:
      "A request to delete your account is kept for 3 years after we close it, as proof that we handled it.",
  },
  {
    // B1: an enquiry belongs to an account only when both its phone and its email are the account's
    // verified ones (export in full, erase deletes); one sharing a single contact is only counted in
    // the export, and the erase sets that contact to null (`enquiries/enquiries.ts`).
    collection: "enquiries",
    personal: true,
    retention: { kind: "ttl", index: "expiresAt_ttl", seconds: 0 },
    notice:
      "A bulk-order enquiry (your name, phone number, email and message) is deleted 180 days after you send it. If you delete your account, we delete the enquiries sent with both its phone number and its email, and remove your phone number or email from any other enquiry that used it.",
  },
  {
    // Event ids and names only, never a body: nothing about a person.
    collection: "webhook_events",
    personal: false,
    retention: { kind: "ttl", index: "receivedAt_ttl", seconds: 7_776_000 },
    notice: "Payment event ids, used to avoid handling one twice, are deleted after 90 days.",
  },
  {
    // Phones, emails and OTPs of test messages, but development and Preview only (mock providers are
    // refused in production, `isMockForbidden`): `devOnly` keeps it off the public notice.
    collection: "dev_outbox",
    personal: true,
    retention: { kind: "ttl", index: "expiresAt_1", seconds: 0 },
    devOnly: true,
    notice:
      "Test messages in development and Preview, never in the live store, expire after 24 hours.",
  },
  {
    collection: "dev_fake_gateway",
    personal: false,
    retention: { kind: "ttl", index: "expiresAt_ttl", seconds: 0 },
    notice:
      "Test payments in development and Preview, never in the live store, expire after 24 hours.",
  },
  {
    collection: "products",
    personal: false,
    retention: { kind: "kept", why: "not_personal" },
    notice: "The product catalogue holds nothing about a person.",
  },
  {
    collection: "categories",
    personal: false,
    retention: { kind: "kept", why: "not_personal" },
    notice: "The category list holds nothing about a person.",
  },
  {
    collection: "catalogue_migrations",
    personal: false,
    retention: { kind: "kept", why: "not_personal" },
    notice:
      "The record of catalogue updates holds product changes an operator accepted, nothing about a person.",
  },
  {
    collection: "counters",
    personal: false,
    retention: { kind: "kept", why: "not_personal" },
    notice: "The order-number counters hold nothing about a person.",
  },
  {
    collection: "sweep_state",
    personal: false,
    retention: { kind: "kept", why: "not_personal" },
    notice: "The file clean-up bookmark holds nothing about a person.",
  },
  {
    // Written by the staff code, never registered with `registerIndexes`.
    collection: "staff_fence",
    personal: false,
    retention: { kind: "kept", why: "not_personal" },
    notice: "One counter that stops two admin changes clashing holds nothing about a person.",
  },
];
