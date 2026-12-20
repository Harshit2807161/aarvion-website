import { smsOffered } from "../notifications/sms-config.ts";

/** The channels news about new medicines may use, as the person agreed to them. */
export type MarketingChannel = "sms" | "email";

/**
 * `consents.marketing` on a user: the latest choice, when it was made, and for an opt-in the
 * channels its wording named. `channels` is absent on an opt-out, and on an opt-in stored before
 * channels were recorded (2026-12-20), when the only wording was "by SMS and email".
 */
export type MarketingConsent = { optedIn: boolean; at: Date; channels?: MarketingChannel[] };

/**
 * The record of a choice made `now` (sign-up or the privacy page): an opt-in names the channels
 * the person was offered, so email alone while SMS is off (`smsOffered()`), and an opt-out none.
 */
export function marketingConsent(optedIn: boolean, now: Date): MarketingConsent {
  if (!optedIn) return { optedIn, at: now };
  return { optedIn, at: now, channels: smsOffered() ? ["sms", "email"] : ["email"] };
}

/**
 * The channels news may go out on for this consent. A sender reads this, never `optedIn` alone,
 * so an opt-in given "by email" while SMS was off never becomes an SMS once SMS is on.
 */
export function marketingChannelsOf(m: MarketingConsent): MarketingChannel[] {
  if (!m.optedIn) return [];
  return m.channels ?? ["sms", "email"];
}
