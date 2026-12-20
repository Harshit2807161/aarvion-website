/**
 * The data inventory (H10): every collection the store writes, whether it holds personal data,
 * and how long it is kept. It is the privacy page's retention list and is checked against the index registry, so a new collection cannot ship
 * unclassified (`inventory.test.ts`).
 *
 * Pure on purpose: no database import, so the audit and cart index registrations and the privacy
 * page can all import it. The owner's rule (2026-12-19): personal data is kept at most 6 months (180
 * days), longer only where a law requires it. A changed TTL needs a new index name
 * (docs/decisions/db.md), and a changed period or notice bumps `POLICY_VERSION`.
 */
import type { AuditAction } from "../audit.ts";
import { RX_UNUSED_MS } from "../prescriptions/validity.ts";

const YEAR_SEC = 31_557_600; // 365.25 days
const DAY_SEC = 86_400;
const MAX_PERSONAL_SEC = 180 * DAY_SEC; // 15,552,000

/** An audit row expires 8 years after `at` (tax and dispensing records are kept that long). */
export const AUDIT_TTL_SEC = 8 * YEAR_SEC; // 252,460,800
/** Audit rows that explain no sale, payment or prescription: 180 days, by a partial TTL index. */
export const ACCOUNT_AUDIT_ACTIONS = [
  "auth.login",
  "auth.logout",
  "account.profile",
  "account.marketing",
  "account.channel_add",
  "account.channel_change",
  "privacy.export",
] as const satisfies readonly AuditAction[];
export const ACCOUNT_AUDIT_TTL_SEC = MAX_PERSONAL_SEC;
/** A cart nobody changed for 180 days expires. */
export const CART_TTL_SEC = MAX_PERSONAL_SEC;
/** A closed deletion request is deleted after 180 days; its audit rows (ids only) outlive it. */
export const PRIVACY_REQUEST_TTL_SEC = MAX_PERSONAL_SEC;
/** A reviewed prescription no order references is deleted 180 days after it was uploaded. */
export const RX_RETENTION_MS = RX_UNUSED_MS; // 15,552,000,000
/**
 * An unused prescription nobody reviewed goes a day later. A prepaid placement does not write the
 * Rx, so the delete cannot see one in flight; `rxUsableAt` refuses it from `RX_UNUSED_MS` on, and
 * the day between lets every order judged before that commit.
 */
export const RX_PENDING_RETENTION_MS = RX_RETENTION_MS + DAY_SEC * 1000;
/**
 * A bulk-order enquiry is deleted this many days after it was sent (B1). Each
 * enquiry stores its own `expiresAt`, so a change applies to new enquiries without a new index.
 */
export const ENQUIRY_RETENTION_DAYS = 180;
export const ENQUIRY_TTL_MS = ENQUIRY_RETENTION_DAYS * DAY_SEC * 1000; // 15,552,000,000

/**
 * The hourly database backup (`src/server/backup/`) keeps each encrypted archive this many days,
 * so data deleted from the live database (an erase, a retention delete) survives in backups for at
 * most this long. Provisional until the owner's lawyer confirms it (handoff open questions).
 */
export const BACKUP_RETENTION_DAYS = 7;
export const BACKUP_NOTICE = `Encrypted backup copies of the database are kept for ${BACKUP_RETENTION_DAYS} days, so something deleted from the store can stay in a backup for up to ${BACKUP_RETENTION_DAYS} days more before it is gone.`;

export type Retention =
  /** MongoDB expires the document: `index` names the TTL index, `seconds` its `expireAfterSeconds`
   * (0 when each document carries its own absolute `expiresAt`). `shorter`: a second, partial TTL
   * index that expires some of the rows sooner. */
  | {
      kind: "ttl";
      index: string;
      seconds: number;
      shorter?: { index: string; seconds: number };
    }
  /** A scheduled job deletes it (`retention.ts`); `ms` is the age it waits for. */
  | { kind: "job"; job: "prescriptions"; ms: number }
  /** Not deleted by time. `account`: until the customer asks (the erase). `legal_record`: other law
   * requires it. `not_personal`: nothing about a person. */
  | { kind: "kept"; why: "account" | "legal_record" | "not_personal" };

export type InventoryEntry = {
  collection: string;
  personal: boolean;
  retention: Retention;
  /** The plain-English line the privacy page shows. */
  notice: string;
  /** The notice while SMS is off (`smsOffered()`), where the usual one names SMS. */
  noticeEmailOnly?: string;
  /** Exists only in development and Preview; the privacy page skips it. */
  devOnly?: true;
  /** Exists only with Google sign-in: the privacy page lists it while `googleSignInOffered()`. */
  googleOnly?: true;
  /** Added to the notice while Google sign-in is offered. */
  withGoogle?: string;
};

export const PERSONAL_DATA: readonly InventoryEntry[] = [
  {
    collection: "users",
    personal: true,
    retention: { kind: "kept", why: "account" },
    notice:
      "Your account (your name, the number or email you sign in with, your saved addresses and your consents) is kept for as long as you have the account. If you ask us to delete the account, we do so once no order or refund is open, unless the law requires us to keep it.",
    withGoogle:
      "If you connect Google, the account also holds your Google account id until you disconnect it.",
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
    collection: "google_signins",
    personal: true,
    retention: { kind: "ttl", index: "expiresAt_ttl", seconds: 0 },
    googleOnly: true,
    notice:
      "If you start signing in with Google and have not finished, the name, email address and account id Google gave us are deleted shortly after 10 minutes.",
  },
  {
    collection: "rate_limits",
    personal: true,
    retention: { kind: "ttl", index: "expiresAt_ttl", seconds: 0 },
    notice:
      "Counters that limit repeated sign-in attempts and enquiries are deleted automatically when their time window ends, within a day or so.",
  },
  {
    collection: "prescriptions",
    personal: true,
    retention: { kind: "job", job: "prescriptions", ms: RX_RETENTION_MS },
    notice:
      "A prescription that no order uses is deleted, with its file, 180 days after you upload it, or a day later if we have not reviewed it. If it is approved and still valid then, it is kept until it expires. A prescription that an order uses is kept with that order, as our dispensing record, for as long as tax and pharmacy law requires.",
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
      "Your orders, with the items, the totals and the delivery address on each, are kept as our sale record for as long as tax and pharmacy law requires, even if you delete your account. They are not deleted automatically.",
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
    notice:
      "Our records of the order messages and enquiry replies we send you by SMS and email are deleted after 90 days.",
    noticeEmailOnly:
      "Our records of the order messages and enquiry replies we send you by email are deleted after 90 days.",
  },
  {
    collection: "audit_logs",
    personal: true,
    retention: {
      kind: "ttl",
      index: "at_ttl",
      seconds: AUDIT_TTL_SEC,
      shorter: { index: "at_ttl_account_180d", seconds: ACCOUNT_AUDIT_TTL_SEC },
    },
    notice:
      "A log of what happened to your orders, payments, prescriptions, enquiries and deletion requests (with ids, never the contents of a prescription or a message) is kept for 8 years with our sale and dispensing records, also after you delete your account. Its entries about signing in, changing your account and downloading your data are deleted after 180 days.",
  },
  {
    collection: "privacy_requests",
    personal: true,
    retention: { kind: "ttl", index: "closedAt_ttl_180d", seconds: PRIVACY_REQUEST_TTL_SEC },
    notice: "A request to delete your account is deleted 180 days after we close it.",
  },
  {
    // B1: an enquiry belongs to an account only when both its phone and its email are the account's
    // verified ones (export in full, erase deletes); one sharing a single contact is only counted in
    // the export, and the erase sets that contact to null (`enquiries/enquiries.ts`).
    collection: "enquiries",
    personal: true,
    retention: { kind: "ttl", index: "expiresAt_ttl", seconds: 0 },
    notice:
      "A bulk-order enquiry (your name, phone number, email and message) is deleted from the store 180 days after you send it. A copy also goes to our customer care mailbox by email; that copy is not deleted automatically, so ask us if you want it removed. If you delete your account, we delete the enquiries sent with both its phone number and its email, and remove your phone number or email from any other enquiry that used it.",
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
