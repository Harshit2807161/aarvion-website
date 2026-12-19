/**
 * The words of every customer message: the eleven DLT SMS texts, the ten order emails and the
 * bulk-enquiry acknowledgement.
 * Pure: no env, no clock, no I/O. Every text is pinned and awaits owner approval
 * (`docs/owner/copy-approvals.md`); the SMS texts are registered with DLT word for word, so a
 * change here is a re-registration (`docs/dev/runbooks/register-sms-templates.md`).
 *
 * A message carries only the order number, the status, our order link and, for shipped, the courier
 * and AWB (plus the courier's https tracking link in email). Never a name, amount, item, address,
 * prescription content, reason code or staff note.
 */
import { SITE_CONFIG } from "@/config/site";
import { LOOPBACK_HOSTS, type NotifyType, type NotifyVars, type SmsTemplate } from "./rules";

const VAR = "{#var#}";

/**
 * The registered SMS text: ASCII only (straight apostrophes, a hyphen in "5-7"), "Aarvion" in each,
 * every variable `{#var#}`. `on_hold` also fires when an order with no prescription goes on
 * hold, so it names no prescription; `rx_rejected` only ever cancels an order that needs one.
 */
export const DLT_TEXT: Record<SmsTemplate, string> = {
  otp: "{#var#} is your Aarvion login code. It expires in {#var#} minutes. Do not share it with anyone. - Aarvion",
  order_placed: "Aarvion: we have received your order {#var#}. Track it here: {#var#}",
  rx_approved:
    "Aarvion: your prescription for order {#var#} is approved and the order is confirmed. We will pack it next. Details: {#var#}",
  // Reworded 2026-12-19 (build D4), awaiting the owner and DLT registration.
  rx_rejected:
    "Aarvion: we could not approve the prescription for order {#var#}, so the order is cancelled. If you paid online, we will refund you in full. Details: {#var#}",
  shipped: "Aarvion: order {#var#} has shipped with {#var#}, AWB {#var#}. Details: {#var#}",
  delivered: "Aarvion: order {#var#} has been delivered. Details: {#var#}",
  cancelled: "Aarvion: order {#var#} is cancelled. Details: {#var#}",
  refunded:
    "Aarvion: the refund for order {#var#} has been processed. It can take 5-7 working days to reach your account. Details: {#var#}",
  // NEW (D24 I2), awaiting the owner and DLT registration.
  out_of_stock:
    "Aarvion: sorry, an item in order {#var#} is out of stock, so the order is cancelled. If you paid online, we will refund you in full. Details: {#var#}",
  returned_to_sender:
    "Aarvion: the courier could not deliver order {#var#} and returned it to us, so the order is cancelled. If you paid online, we will refund you in full. Details: {#var#}",
  // `rx_rejected`'s text until 2026-12-19, now for holds only.
  on_hold:
    "Aarvion: order {#var#} is on hold and needs your attention. See what to do next: {#var#}",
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
  out_of_stock: ["number", "link"],
  returned_to_sender: ["number", "link"],
  on_hold: ["number", "link"],
};

const ORDER_NUMBER = /^AAR-\d{4}-\d{5,}$/;

/** A guard for the one header-bound value (the subject carries the number) and the hrefs. */
function checkedNumber(number: string): string {
  if (!ORDER_NUMBER.test(number)) throw new Error("template: bad order number");
  return number;
}

/**
 * A URL that is safe to put in an href: https (http only for a loopback host, the same set as `notifyVarsSchema`),
 * no userinfo, and within `max` characters. The same rules as `NotifyVars`, re-checked here
 * because a caller can skip the parse.
 */
function checkedUrl(url: string, max: number): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error("template: bad URL");
  }
  const schemeOk =
    u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK_HOSTS.has(u.hostname));
  if (!schemeOk || u.username || u.password || url.length > max)
    throw new Error("template: bad URL");
  return url;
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

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

const FOOTER = "This is a service message about your Aarvion order.";
/** What a cancel by us says about money: true for prepaid and COD alike (D24 I2). */
const CANCEL_MONEY =
  "If you paid online, we will refund the full amount to the account you paid from. If you chose cash on delivery, there is nothing to pay.";
const ENQUIRY_FOOTER = "Sent by the bulk-order form on the Aarvion store.";

type Body = { subject: string; sentences: string[] };

function bodyFor(type: NotifyType, number: string): Body {
  switch (type) {
    case "order_placed":
      return {
        subject: `We have received your order ${number}`,
        sentences: ["Your order has been received. You can follow it on the order page."],
      };
    case "rx_approved":
      return {
        subject: `Order ${number} is confirmed`,
        sentences: [
          "Your prescription is approved and the order is confirmed. We will pack your medicines next.",
        ],
      };
    case "rx_rejected":
      return {
        subject: `Order ${number} is cancelled`,
        sentences: [
          `We could not approve the prescription for your order, so the order is cancelled. ${CANCEL_MONEY}`,
          "The order page says why. You can order again with a new prescription.",
        ],
      };
    case "on_hold":
      return {
        subject: `Order ${number} is on hold`,
        sentences: [
          "Your order is on hold. The order page says what to do next. If you have a question, contact us.",
        ],
      };
    case "shipped":
      return { subject: `Order ${number} has shipped`, sentences: ["Your order has shipped."] };
    case "delivered":
      return {
        subject: `Order ${number} has been delivered`,
        sentences: ["Your order has been delivered."],
      };
    case "cancelled":
      return { subject: `Order ${number} is cancelled`, sentences: ["Your order is cancelled."] };
    case "out_of_stock":
      return {
        subject: `Order ${number} is cancelled`,
        sentences: [
          `We are sorry: an item in your order is out of stock, so the order is cancelled. ${CANCEL_MONEY}`,
        ],
      };
    case "returned_to_sender":
      return {
        subject: `Order ${number} is cancelled`,
        sentences: [
          `The courier could not deliver your order and returned it to us, so the order is cancelled. ${CANCEL_MONEY}`,
        ],
      };
    case "refunded":
      return {
        subject: `Refund processed for order ${number}`,
        sentences: [
          "Your refund has been processed. It can take 5-7 working days to reach your account.",
        ],
      };
  }
}

const STYLE = {
  body: "margin:0;padding:16px;background:#ffffff;color:#1a1a1a;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5",
  main: "max-width:560px;margin:0 auto",
  h1: "font-size:20px;line-height:1.3;margin:0 0 16px",
  p: "margin:0 0 16px",
  a: "color:#0b4f8a;text-decoration:underline",
  footer: "margin:24px 0 0;font-size:14px;color:#4a4a4a",
};

/**
 * One layout for every email: heading, paragraphs, links (each its own paragraph), footer. A line
 * break in a paragraph becomes `<br>` after escaping.
 */
function layout(
  title: string,
  paragraphs: string[],
  links: { href: string; label: string }[],
  footer = FOOTER,
): string {
  const ps = paragraphs.map((p) => `<p style="${STYLE.p}">${esc(p).replaceAll("\n", "<br>")}</p>`);
  const ls = links.map(
    (l) =>
      `<p style="${STYLE.p}"><a href="${esc(l.href)}" style="${STYLE.a}">${esc(l.label)}</a></p>`,
  );
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${esc(title)}</title>`,
    "</head>",
    `<body style="${STYLE.body}">`,
    `<main style="${STYLE.main}">`,
    `<h1 style="${STYLE.h1}">${esc(title)}</h1>`,
    ...ps,
    ...ls,
    `<p style="${STYLE.footer}">${esc(footer)}<br>${esc(SITE_CONFIG.storeName)}</p>`,
    "</main>",
    "</body>",
    "</html>",
  ].join("\n");
}

/** Subject, HTML and text for one order email; the HTML escapes every variable. */
export function renderEmail(
  type: NotifyType,
  vars: NotifyVars,
): { subject: string; html: string; text: string } {
  const number = checkedNumber(vars.number);
  const orderUrl = checkedUrl(vars.link, 60);
  const { subject, sentences } = bodyFor(type, number);
  const paragraphs = [...sentences];
  const links = [{ href: orderUrl, label: `View order ${number}` }];
  if (type === "shipped") {
    const courier = need(vars.courier, "courier");
    const awb = need(vars.awb, "awb");
    paragraphs.push(`Courier: ${courier}, AWB ${awb}.`);
    if (vars.trackingUrl !== null) {
      links.push({ href: checkedUrl(vars.trackingUrl, 256), label: `Track with ${courier}` });
    }
  }
  const html = layout(subject, paragraphs, links);
  const text = [
    subject,
    ...paragraphs,
    ...links.map((l) => `${l.label}: ${l.href}`),
    `${FOOTER}\n${SITE_CONFIG.storeName}`,
  ].join("\n\n");
  return { subject, html, text };
}

/**
 * Where an enquiry email goes when `ENQUIRY_INBOX` is unset and the email provider is the mock:
 * the dev outbox (`/dev/outbox?to=`). The `.test` domain cannot receive mail.
 */
export const DEV_ENQUIRY_INBOX = "bulk-enquiries@aarvion.test";

const ACK_FOOTER =
  "Sent because this email address was entered in the bulk-order form on the Aarvion store.";
/** One plain name: letters and marks, with an apostrophe or hyphen inside. No dots, digits or "@". */
const FIRST_NAME = /^\p{L}[\p{L}\p{M}]*(?:['’-][\p{L}\p{M}]+)*$/u;

/**
 * The buyer's acknowledgement of a bulk-order enquiry (D1). Anyone can type someone else's address
 * into the form, so nothing typed is echoed but the first name, and that only when it is one plain
 * name of at most 30 characters: never the request, a link or a product.
 */
export function renderEnquiryAck(e: { name: string }): {
  subject: string;
  html: string;
  text: string;
} {
  const first = e.name.trim().split(/\s+/)[0] ?? "";
  const named = first.length <= 30 && FIRST_NAME.test(first);
  const subject = "We have received your bulk-order enquiry";
  const care = SITE_CONFIG.customerCare;
  const paragraphs = [
    named ? `Hello ${first},` : "Hello,",
    "Thank you for your bulk-order enquiry. We will contact you on the mobile number or email address you gave.",
    ...(care ? [`Customer care: ${care.email}, ${care.phone}, ${care.hours}.`] : []),
    "If you did not send this enquiry, you can ignore this email.",
  ];
  const html = layout(subject, paragraphs, [], ACK_FOOTER);
  const text = [subject, ...paragraphs, `${ACK_FOOTER}\n${SITE_CONFIG.storeName}`].join("\n\n");
  return { subject, html, text };
}

/** What the inbox email shows of an enquiry: the buyer's own words, so every value is escaped. */
export type EnquiryEmailVars = {
  name: string;
  /** `+91` and ten digits, as stored; null once a privacy erase removed it. */
  phone: string | null;
  email: string | null;
  request: string;
  productSlug?: string;
  /** The enquiry's id (hex): the "Ref:" line a privacy erase finds this email by. */
  ref: string;
  createdAt: Date;
};

const IST = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  dateStyle: "medium",
  timeStyle: "short",
});

/** The email that tells the owner's inbox about a bulk-order enquiry (B1). */
export function renderEnquiryEmail(e: EnquiryEmailVars): {
  subject: string;
  html: string;
  text: string;
} {
  const subject = e.productSlug
    ? `New bulk-order enquiry: ${e.productSlug}`
    : "New bulk-order enquiry";
  const removed = "removed at that person’s request";
  const phone = e.phone ? `+91 ${e.phone.slice(-10, -5)} ${e.phone.slice(-5)}` : removed;
  const details = [
    `Name: ${e.name}`,
    `Phone: ${phone}`,
    `Email: ${e.email ?? removed}`,
    ...(e.productSlug ? [`Product: ${e.productSlug}`] : []),
    `Sent: ${IST.format(e.createdAt)} IST`,
    `Ref: ${e.ref}`,
  ];
  const paragraphs = [...details, "Request:", e.request];
  const html = layout(subject, paragraphs, [], ENQUIRY_FOOTER);
  const text = [subject, details.join("\n"), `Request:\n${e.request}`, ENQUIRY_FOOTER].join("\n\n");
  return { subject, html, text };
}
