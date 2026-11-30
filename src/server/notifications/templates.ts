/**
 * The words of every customer message: the eight DLT SMS texts (the order emails join them in the next change).
 * Pure: no env, no clock, no I/O. Every text is pinned and awaits owner approval
 * (`docs/owner/copy-approvals.md`); the SMS texts are registered with DLT word for word, so a
 * change here is a re-registration (`docs/dev/runbooks/register-sms-templates.md`).
 *
 * A message carries only the order number, the status, our order link and, for shipped, the courier
 * and AWB (plus the courier's https tracking link in email). Never a name, amount, item, address,
 * prescription content, reason code or staff note.
 */
import type { NotifyType, NotifyVars, SmsTemplate } from "./rules";

const VAR = "{#var#}";

/**
 * The registered SMS text: ASCII only (straight apostrophes, a hyphen in "5-7"), "Aarvion" in each,
 * every variable `{#var#}`. `rx_rejected` also fires when an order with no prescription goes on
 * hold, so it names no prescription.
 */
export const DLT_TEXT: Record<SmsTemplate, string> = {
  otp: "{#var#} is your Aarvion login code. It expires in {#var#} minutes. Do not share it with anyone. - Aarvion",
  order_placed:
    "Aarvion: we have received your order {#var#}. A pharmacist will check your prescription next. Details: {#var#}",
  rx_approved:
    "Aarvion: your prescription for order {#var#} is approved and the order is confirmed. We will pack it next. Details: {#var#}",
  rx_rejected:
    "Aarvion: order {#var#} is on hold and needs your attention. See what to do next: {#var#}",
  shipped: "Aarvion: order {#var#} has shipped with {#var#}, AWB {#var#}. Details: {#var#}",
  delivered: "Aarvion: order {#var#} has been delivered. Details: {#var#}",
  cancelled: "Aarvion: order {#var#} is cancelled. Details: {#var#}",
  refunded:
    "Aarvion: the refund for order {#var#} has been processed. It can take 5-7 working days to reach your account. Details: {#var#}",
};

/** The variable names of each template, in the order its `{#var#}` slots appear. */
export const SMS_VAR_ORDER: Record<SmsTemplate, readonly string[]> = {
  otp: ["code", "minutes"],
  order_placed: ["number", "link"],
  rx_approved: ["number", "link"],
  rx_rejected: ["number", "link"],
  shipped: ["number", "courier", "awb", "link"],
  delivered: ["number", "link"],
  cancelled: ["number", "link"],
  refunded: ["number", "link"],
};

const ORDER_NUMBER = /^AAR-\d{4}-\d{5,}$/;

/** A guard for the one value that may end up in a header (the email subject carries the number). */
function checkedNumber(number: string): string {
  if (!ORDER_NUMBER.test(number)) throw new Error("template: bad order number");
  return number;
}

function need(value: string | null, name: string): string {
  if (value === null) throw new Error(`template: ${name} is required`);
  return value;
}

/** The SMS variables for a message type, keyed and ordered by `SMS_VAR_ORDER`. */
export function renderSms(
  type: NotifyType,
  vars: NotifyVars,
): { template: SmsTemplate; vars: Record<string, string> } {
  const all: Record<string, string | null> = {
    number: checkedNumber(vars.number),
    courier: vars.courier,
    awb: vars.awb,
    link: vars.link,
  };
  const out: Record<string, string> = {};
  for (const key of SMS_VAR_ORDER[type]) out[key] = need(all[key] ?? null, key);
  return { template: type, vars: out };
}

/** The text a recipient would read: `{#var#}` filled in order. For tests and the mock outbox. */
export function fillDlt(template: SmsTemplate, vars: Record<string, string>): string {
  const names = SMS_VAR_ORDER[template];
  let i = 0;
  return DLT_TEXT[template].replaceAll(VAR, () => {
    const key = names[i++];
    const value = key === undefined ? undefined : vars[key];
    if (value === undefined) throw new Error(`fillDlt: missing variable ${key}`);
    return value;
  });
}
