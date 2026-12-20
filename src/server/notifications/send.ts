/**
 * The outbox sender (N6), run by `GET /api/cron/notify` every minute. It recovers expired leases,
 * then claims and sends due messages one at a time until `limit` claims or the time budget. The
 * destination is read from `users` at send time (verified channels only), so a changed number gets
 * the message and a removed one is `skipped`. Logs carry the message id, type, channel, outcome and
 * an error name only: never a phone, an email, a variable or a provider body.
 */
import { findUserById } from "../auth/users.ts";
import { getDeps } from "../deps.ts";
import { findEnquiry, recordEnquiryEmail } from "../enquiries/enquiries.ts";
import { getEnv } from "../env.ts";
import { log } from "../log.ts";
import { ProviderError } from "../providers/provider-error.ts";
import { maskEmail, maskPhone } from "../security/mask.ts";
import { hitRateLimit } from "../security/rate-limit.ts";
import {
  ENQUIRY_ACK_TYPE,
  ENQUIRY_NOTIFY_TYPE,
  lostEnquiryEmails,
  claimNext,
  originOf,
  recoverExpiredLeases,
  settle,
  type EnquiryNotificationDoc,
  type NotificationDoc,
  type OutboxDoc,
  type SettleOutcome,
} from "./outbox.ts";
import { NOTIFY_RATE, SEND_BATCH, STALE_AFTER_MS, retryAt, verifiedDestination } from "./rules.ts";
import { assertSendable } from "./sendable.ts";
import { smsOffered } from "./sms-config.ts";
import {
  DEV_ENQUIRY_INBOX,
  renderEmail,
  renderEnquiryAck,
  renderEnquiryEmail,
  renderSms,
} from "./templates.ts";

/**
 * After this long a run claims no new message, so it ends inside the route's `maxDuration` (60 s)
 * even when a provider is slow: a send already started can add one 10 s provider timeout.
 */
export const NOTIFY_SEND_BUDGET_MS = 45_000;
/** A message refused because a mock or test sender is configured in production waits this long. */
export const MOCK_DEFER_MS = 600_000;
/** A message whose handling failed before any send (a database error) is retried this soon. */
const ERROR_DEFER_MS = 60_000;

export type SendCounts = {
  sent: number;
  skipped: number;
  retried: number;
  deferred: number;
  dead: number;
  recovered: { resent: number; lost: number };
};

/** `error`: what the line logs by class name (`log.error`), when the outcome came from one. */
type Decision = { outcome: SettleOutcome; label: string; error?: unknown };

/**
 * How a failed provider call settles:
 * - `retryable` with reason `timeout`, or status 502 or 504 (a gateway that may have passed the
 *   request on), a Resend 409 `idempotency_conflict`, and any error that is not a `ProviderError`:
 *   the message may have gone, so `dead` `outcome_unknown`, never resent;
 * - `retryable` otherwise (`network`, 408, 429, 500, 503): retried after `retryAt`, or `dead` once
 *   the waits are used up;
 * - `permanent` `no_template`: `skipped` (that template is not registered yet);
 * - other `permanent`: `dead`.
 */
function onFailure(msg: OutboxDoc, e: unknown, now: Date): Decision {
  const unknown = {
    outcome: { kind: "dead", error: "outcome_unknown" },
    label: "dead:outcome_unknown",
    error: e,
  } as const;
  if (!(e instanceof ProviderError)) return unknown;
  if (e.message === "idempotency_conflict") return unknown;
  if (e.code === "permanent") {
    return e.message === "no_template"
      ? {
          outcome: { kind: "skipped", reason: "no_template" },
          label: "skipped:no_template",
          error: e,
        }
      : { outcome: { kind: "dead", error: "permanent" }, label: "dead:permanent", error: e };
  }
  if (e.message === "timeout" || e.status === 502 || e.status === 504) return unknown;
  // `attempts` counts this claim, so the retries already made are one fewer.
  const at = retryAt(msg.attempts - 1, now);
  return at
    ? { outcome: { kind: "retry", error: "retryable", at }, label: "retry", error: e }
    : { outcome: { kind: "dead", error: "retryable" }, label: "dead:retryable", error: e };
}

const SKIPPED_NO_CHANNEL: Decision = {
  outcome: { kind: "skipped", reason: "no_channel" },
  label: "skipped:no_channel",
};

/**
 * An enquiry email, after the stale and sendable checks. The inbox's (B1) goes to `ENQUIRY_INBOX`, or
 * the dev sink when that is unset and the email provider is the mock; the acknowledgement (D1) goes
 * to the buyer's address. `skipped` `no_channel` when there is no address (no inbox, or an erase
 * removed the buyer's) or the enquiry is gone (erased, or past its TTL). No per-user rate limit: the
 * route limits enquiries per IP, the inbox cap limits their emails and `ENQUIRY_ACK_LIMIT` limits
 * acknowledgements per address.
 */
async function decideEnquiry(msg: EnquiryNotificationDoc, now: Date): Promise<Decision> {
  const deps = getDeps();
  const enquiry = await findEnquiry(msg.enquiryId);
  if (!enquiry) return SKIPPED_NO_CHANNEL;
  const ack = msg.type === ENQUIRY_ACK_TYPE;
  const inbox = getEnv().ENQUIRY_INBOX ?? (deps.email.kind === "mock" ? DEV_ENQUIRY_INBOX : null);
  const to = ack ? enquiry.email : inbox;
  if (!to) return SKIPPED_NO_CHANNEL;
  const rendered = ack
    ? renderEnquiryAck(enquiry)
    : renderEnquiryEmail({ ...enquiry, ref: enquiry._id.toHexString() });
  let providerMessageId: string;
  try {
    ({ providerMessageId } = await deps.email.send({
      to,
      ...rendered,
      idempotencyKey: msg.dedupeKey,
    }));
  } catch (e) {
    return onFailure(msg, e, now);
  }
  return { outcome: { kind: "sent", providerMessageId, toMasked: maskEmail(to) }, label: "sent" };
}

/** Decides one claimed message, sending it when every check passes. */
async function decide(msg: OutboxDoc, now: Date): Promise<Decision> {
  // A staff resend's copy counts from its original's creation (`originOf`), never its own.
  if (originOf(msg).getTime() <= now.getTime() - STALE_AFTER_MS) {
    return { outcome: { kind: "dead", error: "stale" }, label: "dead:stale" };
  }
  const deps = getDeps();
  try {
    assertSendable(deps, msg.channel);
  } catch (e) {
    const at = new Date(now.getTime() + MOCK_DEFER_MS);
    return {
      outcome: { kind: "defer", at, error: "mock_in_production" },
      label: "deferred:mock_in_production",
      error: e,
    };
  }
  if ("enquiryId" in msg) return decideEnquiry(msg, now);
  return decideOrder(msg, deps, now);
}

/** An order message, after the stale and sendable checks. */
async function decideOrder(
  msg: NotificationDoc,
  deps: ReturnType<typeof getDeps>,
  now: Date,
): Promise<Decision> {
  // Queued before SMS was turned off: no channel carries it now.
  if (msg.channel === "sms" && !smsOffered()) return SKIPPED_NO_CHANNEL;
  const user = await findUserById(msg.userId);
  const to = user ? verifiedDestination(user, msg.channel) : null;
  if (!to) return SKIPPED_NO_CHANNEL;
  // Render first: a template that cannot be rendered (a null courier, a link the rules refuse)
  // sent nothing, so it is `dead` `permanent`, never `outcome_unknown` (which asks staff to confirm).
  let call: () => Promise<{ providerMessageId: string }>;
  try {
    if (msg.channel === "sms") {
      const { template, vars } = renderSms(msg.type, msg.vars);
      call = () => deps.sms.send({ to, templateId: template, vars });
    } else {
      const rendered = renderEmail(msg.type, msg.vars);
      call = () => deps.email.send({ to, ...rendered, idempotencyKey: msg.dedupeKey });
    }
  } catch (e) {
    return { outcome: { kind: "dead", error: "permanent" }, label: "dead:permanent", error: e };
  }
  const rate = await hitRateLimit({
    key: `notify:user:${msg.userId.toHexString()}:${msg.channel}`,
    ...NOTIFY_RATE,
    now,
  });
  if (!rate.allowed) {
    return {
      outcome: { kind: "defer", at: rate.resetAt },
      label: "deferred:rate_limited",
    };
  }

  let providerMessageId: string;
  try {
    ({ providerMessageId } = await call());
  } catch (e) {
    return onFailure(msg, e, now);
  }
  const toMasked = msg.channel === "sms" ? maskPhone(to) : maskEmail(to);
  return { outcome: { kind: "sent", providerMessageId, toMasked }, label: "sent" };
}

/** Outcomes logged at info: expected, and nothing for anyone to act on. */
const QUIET_LABELS: ReadonlySet<string> = new Set(["skipped:no_channel", "deferred:rate_limited"]);

/**
 * Runs an enquiry email write-back without letting it stop the run: the remaining messages
 * (customers' order messages among them) still go. A failure is logged by error name and ids.
 */
async function writeBack(fn: () => Promise<void>, notificationId?: string): Promise<void> {
  try {
    await fn();
  } catch (e) {
    log.error("enquiry email outcome", e, notificationId ? { notificationId } : {});
  }
}

/** The enquiry's `emailOutcome` for each final settle; a retry or defer keeps it queued. */
const ENQUIRY_OUTCOME: Partial<Record<SettleOutcome["kind"], "sent" | "failed" | "not_sent">> = {
  sent: "sent",
  dead: "failed",
  skipped: "not_sent",
};

const COUNTER: Record<SettleOutcome["kind"], keyof Omit<SendCounts, "recovered">> = {
  sent: "sent",
  skipped: "skipped",
  retry: "retried",
  defer: "deferred",
  dead: "dead",
};

/**
 * One sender run at `now`. First `recoverExpiredLeases(now)` (an expired SMS lease is `dead`
 * `outcome_unknown`, never resent; an expired email lease is resent under the same idempotency key
 * until it has used `TOTAL_SENDS`), then up to `limit` claims. Each claimed message, in order:
 * 1. created `STALE_AFTER_MS` (48 h) ago or more: `dead` `stale`;
 * 2. `assertSendable` refuses (a mock or the Resend test sender where mocks are forbidden): `defer`
 *    `MOCK_DEFER_MS` with `mock_in_production`, so it is never `sent` and waits for a fixed config;
 * 3. an SMS while SMS is off, no user, or no verified destination on that channel: `skipped`
 *    `no_channel`;
 * 4. over `notify:user:<id>:<channel>` (10 per hour): `defer` to the window's reset;
 * 5. send (email with `idempotencyKey` = `dedupeKey`), then `sent` with `toMasked`, or the failure
 *    as `onFailure` decides.
 * Every settle passes the claim's lease, so a run that lost its lease changes nothing. A message
 * whose handling throws before any send (a database error) is deferred `ERROR_DEFER_MS`. After
 * `NOTIFY_SEND_BUDGET_MS` the run claims nothing more. Runs may overlap: every claim and settle is
 * conditional, so each message is handled by one run.
 */
export async function sendDueNotifications(i: { now: Date; limit?: number }): Promise<SendCounts> {
  const startedAt = getDeps().now().getTime();
  const elapsed = () => getDeps().now().getTime() - startedAt;
  const at = () => new Date(i.now.getTime() + elapsed());
  const counts: SendCounts = {
    sent: 0,
    skipped: 0,
    retried: 0,
    deferred: 0,
    dead: 0,
    recovered: await recoverExpiredLeases(i.now),
  };
  await writeBack(() => lostEnquiryEmails(i.now).then((ids) => recordEnquiryEmail(ids, "failed")));
  if (counts.recovered.resent + counts.recovered.lost > 0) {
    log.info("notify recovered", counts.recovered);
  }
  for (let n = 0; n < (i.limit ?? SEND_BATCH); n++) {
    if (elapsed() >= NOTIFY_SEND_BUDGET_MS) {
      log.info("notify budget spent");
      break;
    }
    const msg = await claimNext(at());
    if (!msg) break;
    const lease = msg.leaseUntil as Date; // claimNext always sets it
    let decision: Decision;
    try {
      decision = await decide(msg, at());
    } catch (e) {
      decision = {
        outcome: { kind: "defer", at: new Date(at().getTime() + ERROR_DEFER_MS) },
        label: "deferred:error",
        error: e,
      };
    }
    const settled = await settle(msg._id, at(), decision.outcome, lease);
    // Ids, enums and labels only: never the destination, the vars or the body.
    const fields = { notificationId: msg._id.toHexString(), type: msg.type, channel: msg.channel };
    if (!settled) {
      log.error("notify", decision.error, { ...fields, label: "lease_lost" });
      continue;
    }
    counts[COUNTER[decision.outcome.kind]]++;
    // An enquiry email that settled for good: the enquiry records it, so staff see it (B1 part 2).
    const final = ENQUIRY_OUTCOME[decision.outcome.kind];
    if (msg.type === ENQUIRY_NOTIFY_TYPE && final) {
      const id = msg.enquiryId;
      await writeBack(() => recordEnquiryEmail([id], final), fields.notificationId);
    }
    // A customer with no verified channel, or one at the rate limit, is normal: not an alert.
    if (QUIET_LABELS.has(decision.label) || decision.outcome.kind === "sent") {
      log.info("notify", { ...fields, label: decision.label });
    } else {
      log.error("notify", decision.error, { ...fields, label: decision.label });
    }
  }
  return counts;
}
