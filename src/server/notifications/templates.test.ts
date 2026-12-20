import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SITE_CONFIG } from "@/config/site";
import { findClaims } from "../../../tests/helpers/claims";
import { NOTIFY_TYPES, SMS_TEMPLATES, notifyTypeFor, notifyVarsSchema, orderLink } from "./rules";
import type { NotifyType, NotifyVars, SmsTemplate } from "./rules";
import {
  DLT_TEXT,
  SMS_VAR_ORDER,
  fillDlt,
  renderEmail,
  renderEnquiryAck,
  renderEnquiryEmail,
  renderSms,
} from "./templates";

const APP = "https://shop.example.test";
const NUMBER = "AAR-2611-00042";
const vars: NotifyVars = {
  number: NUMBER,
  link: orderLink(APP, NUMBER),
  courier: "Delhivery",
  awb: "DL1234567890",
  trackingUrl: "https://track.example.test/DL1234567890",
};

/** The text of an HTML part: tags dropped, the five escapes undone, whitespace collapsed. */
function stripTags(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/g, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
}

describe("DLT_TEXT", () => {
  it("has the 11 texts to register, pinned word for word", () => {
    expect(DLT_TEXT).toEqual({
      otp: "{#var#} is your Aarvion login code. It expires in {#var#} minutes. Do not share it with anyone. - Aarvion",
      order_placed: "Aarvion: we have received your order {#var#}. Track it here: {#var#}",
      rx_approved:
        "Aarvion: your prescription for order {#var#} is approved and the order is confirmed. We will pack it next. Details: {#var#}",
      rx_rejected:
        "Aarvion: we could not approve the prescription for order {#var#}, so the order is cancelled. If you paid online, we will refund you in full. Details: {#var#}",
      shipped: "Aarvion: order {#var#} has shipped with {#var#}, AWB {#var#}. Details: {#var#}",
      delivered: "Aarvion: order {#var#} has been delivered. Details: {#var#}",
      cancelled: "Aarvion: order {#var#} is cancelled. Details: {#var#}",
      refunded:
        "Aarvion: the refund for order {#var#} has been processed. It can take 5-7 working days to reach your account. Details: {#var#}",
      out_of_stock:
        "Aarvion: sorry, an item in order {#var#} is out of stock, so the order is cancelled. If you paid online, we will refund you in full. Details: {#var#}",
      returned_to_sender:
        "Aarvion: the courier could not deliver order {#var#} and returned it to us, so the order is cancelled. If you paid online, we will refund you in full. Details: {#var#}",
      on_hold:
        "Aarvion: order {#var#} is on hold and needs your attention. See what to do next: {#var#}",
    });
  });
  it("is ASCII only, names Aarvion and has one {#var#} per declared variable", () => {
    for (const t of SMS_TEMPLATES) {
      expect(DLT_TEXT[t], t).toMatch(/^[\x20-\x7E]+$/);
      expect(DLT_TEXT[t], t).toContain("Aarvion");
      expect(DLT_TEXT[t].split("{#var#}").length - 1, t).toBe(SMS_VAR_ORDER[t].length);
    }
  });
  it("declares the variable order", () => {
    expect(SMS_VAR_ORDER.otp).toEqual(["code", "minutes"]);
    expect(SMS_VAR_ORDER.shipped).toEqual(["number", "courier", "awb", "link"]);
    for (const t of NOTIFY_TYPES.filter((n) => n !== "shipped")) {
      expect(SMS_VAR_ORDER[t], t).toEqual(["number", "link"]);
    }
  });
  it("fits one SMS part, or the pinned two, with the longest allowed values", () => {
    // A 14-character order number, a 30-character courier and AWB, a 60-character link (the
    // most `notifyVarsSchema` allows), a 6-digit code and 2-digit minutes.
    const longest: Record<string, string> = {
      code: "123456",
      minutes: "10",
      number: NUMBER,
      courier: "C".repeat(30),
      awb: "A".repeat(30),
      link: "h".repeat(60),
    };
    const parts: Record<SmsTemplate, number> = {
      otp: 1,
      order_placed: 1,
      delivered: 1,
      cancelled: 1,
      rx_approved: 2,
      rx_rejected: 2,
      shipped: 2,
      refunded: 2,
      out_of_stock: 2,
      returned_to_sender: 2,
      on_hold: 1,
    };
    for (const t of SMS_TEMPLATES) {
      const len = fillDlt(t, longest).length;
      // 160 characters in one part, 153 in each part of a longer message.
      const n = len <= 160 ? 1 : Math.ceil(len / 153);
      expect(n, `${t} is ${len} characters`).toBe(parts[t]);
    }
  });
});

describe("fillDlt", () => {
  it("substitutes {#var#} in the declared order", () => {
    expect(fillDlt("shipped", { number: "N", courier: "C", awb: "A", link: "L" })).toBe(
      "Aarvion: order N has shipped with C, AWB A. Details: L",
    );
  });
  it("does not re-substitute a placeholder that sits inside a value", () => {
    expect(fillDlt("delivered", { number: "{#var#}", link: "L" })).toBe(
      "Aarvion: order {#var#} has been delivered. Details: L",
    );
  });
  it("throws on a missing variable", () => {
    expect(() => fillDlt("delivered", { number: "N" })).toThrow();
  });
});

describe("renderSms", () => {
  it("returns the template and only its variables, in order", () => {
    const r = renderSms("shipped", vars);
    expect(r.template).toBe("shipped");
    expect(Object.keys(r.vars)).toEqual(["number", "courier", "awb", "link"]);
    expect(r.vars).toEqual({
      number: NUMBER,
      courier: "Delhivery",
      awb: "DL1234567890",
      link: vars.link,
    });
  });
  it("never carries the tracking URL or an unused courier", () => {
    expect(renderSms("delivered", vars)).toEqual({
      template: "delivered",
      vars: { number: NUMBER, link: vars.link },
    });
    expect(JSON.stringify(renderSms("shipped", vars))).not.toContain("track.example");
  });
  it("throws when shipped lacks the courier or the AWB", () => {
    expect(() => renderSms("shipped", { ...vars, awb: null })).toThrow();
    expect(() => renderSms("shipped", { ...vars, courier: null })).toThrow();
  });
  it("refuses an order number that is not an order number", () => {
    expect(() => renderSms("delivered", { ...vars, number: "x\ny" })).toThrow();
  });
});

describe("renderEmail", () => {
  it("escapes every variable in the HTML and leaves the text part raw", () => {
    const e = renderEmail("shipped", { ...vars, courier: "A&B" });
    expect(e.html).toContain("A&amp;B");
    expect(e.html).not.toContain("A&B");
    expect(e.text).toContain("A&B");
    const x = renderEmail("shipped", { ...vars, courier: `<script>"'` });
    expect(x.html).not.toContain("<script>");
    expect(x.html).toContain("&lt;script&gt;&quot;&#39;");
  });
  it("adds the tracking link only when there is an https tracking URL", () => {
    const on = renderEmail("shipped", vars);
    expect(on.html).toContain('href="https://track.example.test/DL1234567890"');
    expect(on.html).toContain("Track with Delhivery");
    expect(on.text).toContain("https://track.example.test/DL1234567890");
    const off = renderEmail("shipped", { ...vars, trackingUrl: null });
    expect(off.html).not.toContain("track.example");
    expect(off.html).not.toContain("Track with");
    expect(off.text).not.toContain("track.example");
    expect(off.text).not.toContain("Track with");
  });
  it("shows the courier and AWB for shipped, and for no other type", () => {
    const s = renderEmail("shipped", vars);
    expect(s.text).toContain("Courier: Delhivery, AWB DL1234567890.");
    expect(s.html).toContain("Courier: Delhivery, AWB DL1234567890.");
    for (const t of NOTIFY_TYPES.filter((n) => n !== "shipped")) {
      const e = renderEmail(t, vars);
      expect(e.text, t).not.toContain("Delhivery");
      expect(e.text, t).not.toContain("DL1234567890");
      expect(e.html, t).not.toContain("track.example");
    }
  });
  it("throws when shipped lacks the courier or the AWB", () => {
    expect(() => renderEmail("shipped", { ...vars, awb: null })).toThrow();
    expect(() => renderEmail("shipped", { ...vars, courier: null })).toThrow();
  });
  it("refuses a link or tracking URL the schema would refuse, and a bad order number", () => {
    const bad = (over: Partial<NotifyVars>) => () => renderEmail("shipped", { ...vars, ...over });
    expect(bad({ link: "javascript:alert(1)" })).toThrow();
    expect(bad({ link: "http://shop.example.test/order/AAR-2611-00042" })).toThrow();
    expect(bad({ link: "https://u:p@shop.example.test/order/AAR-2611-00042" })).toThrow();
    expect(bad({ link: `https://${"a".repeat(60)}.test/order/AAR-2611-00042` })).toThrow();
    expect(bad({ trackingUrl: "javascript:alert(1)" })).toThrow();
    expect(bad({ trackingUrl: "http://track.example.test/x" })).toThrow();
    expect(bad({ trackingUrl: "https://user:pw@track.example.test/x" })).toThrow();
    expect(bad({ trackingUrl: `https://track.example.test/${"a".repeat(300)}` })).toThrow();
    expect(bad({ number: "AAR-2611-00042\nBcc: x" })).toThrow();
    // The localhost development fallback is the one http link allowed.
    expect(
      bad({ link: "http://localhost:3000/order/AAR-2611-00042", trackingUrl: null }),
    ).not.toThrow();
    // ... and so is every loopback host `notifyVarsSchema` accepts (rules.ts), no other.
    for (const host of ["127.0.0.1:3000", "[::1]:3000"]) {
      expect(
        bad({ link: `http://${host}/order/AAR-2611-00042`, trackingUrl: null }),
        host,
      ).not.toThrow();
    }
    expect(
      bad({ link: "http://192.168.0.1:3000/order/AAR-2611-00042", trackingUrl: null }),
    ).toThrow();
  });
  it("has the subjects and the status sentences, pinned", () => {
    const want: Record<NotifyType, [string, string]> = {
      order_placed: [
        `We have received your order ${NUMBER}`,
        "Your order has been received. You can follow it on the order page.",
      ],
      rx_approved: [
        `Order ${NUMBER} is confirmed`,
        "Your prescription is approved and the order is confirmed. We will pack your medicines next.",
      ],
      rx_rejected: [
        `Order ${NUMBER} is cancelled`,
        "We could not approve the prescription for your order, so the order is cancelled. If you paid online, we will refund the full amount to the account you paid from. If you chose cash on delivery, there is nothing to pay.",
      ],
      on_hold: [
        `Order ${NUMBER} is on hold`,
        "Your order is on hold. The order page says what to do next. If you have a question, contact us.",
      ],
      shipped: [`Order ${NUMBER} has shipped`, "Your order has shipped."],
      delivered: [`Order ${NUMBER} has been delivered`, "Your order has been delivered."],
      cancelled: [`Order ${NUMBER} is cancelled`, "Your order is cancelled."],
      refunded: [
        `Refund processed for order ${NUMBER}`,
        "Your refund has been processed. It can take 5-7 working days to reach your account.",
      ],
      out_of_stock: [
        `Order ${NUMBER} is cancelled`,
        "We are sorry: an item in your order is out of stock, so the order is cancelled. If you paid online, we will refund the full amount to the account you paid from. If you chose cash on delivery, there is nothing to pay.",
      ],
      returned_to_sender: [
        `Order ${NUMBER} is cancelled`,
        "The courier could not deliver your order and returned it to us, so the order is cancelled. If you paid online, we will refund the full amount to the account you paid from. If you chose cash on delivery, there is nothing to pay.",
      ],
    };
    for (const t of NOTIFY_TYPES) {
      const e = renderEmail(t, vars);
      expect(e.subject, t).toBe(want[t][0]);
      expect(e.text, t).toContain(want[t][1]);
      expect(stripTags(e.html), t).toContain(want[t][1]);
    }
  });
  it("orders the body: status sentence, order link, footer", () => {
    const e = renderEmail("delivered", vars);
    const i = e.text.indexOf("Your order has been delivered.");
    const j = e.text.indexOf(`View order ${NUMBER}`);
    const k = e.text.indexOf("This is a service message about your Aarvion order.");
    expect(i).toBeGreaterThanOrEqual(0);
    expect(j).toBeGreaterThan(i);
    expect(k).toBeGreaterThan(j);
    expect(e.text.trimEnd().endsWith(SITE_CONFIG.storeName)).toBe(true);
    expect(stripTags(e.html)).toContain(
      `This is a service message about your Aarvion order. ${SITE_CONFIG.storeName}`,
    );
  });
  it("is plain accessible HTML: lang, title, no images, no external loads, one <a> per link", () => {
    for (const t of NOTIFY_TYPES) {
      const { html, subject } = renderEmail(t, vars);
      expect(html, t).toMatch(/^<!doctype html>/i);
      expect(html, t).toContain('<html lang="en">');
      expect(html, t).toContain('<meta charset="utf-8">');
      expect(html, t).toContain(`<title>${subject}</title>`);
      expect(html, t).toContain("<h1");
      expect(html, t).not.toMatch(/<img|src=|http:\/\/|<script|<link|<iframe|url\(|@import/i);
      const links = (html.match(/<a /g) ?? []).length;
      expect(links, t).toBe(t === "shipped" ? 2 : 1);
    }
  });
  it("keeps the text part to the same sentences as the HTML", () => {
    for (const t of NOTIFY_TYPES) {
      const e = renderEmail(t, vars);
      const plain = stripTags(e.html);
      const lines = e.text
        .split("\n")
        .map((l) => l.trim().replace(/: https?:\/\/\S+$/, ""))
        .filter(Boolean);
      for (const line of lines) expect(plain, `${t}: ${line}`).toContain(line);
    }
  });
  it("accepts every NotifyVars the schema accepts", () => {
    const parsed = notifyVarsSchema(APP).parse(vars);
    for (const t of NOTIFY_TYPES) expect(() => renderEmail(t, parsed)).not.toThrow();
  });
});

describe("privacy and claims", () => {
  const { products } = JSON.parse(readFileSync("data/products.json", "utf8")) as {
    products: { slug: string; name: string; familySlug: string }[];
  };
  const everything = (t: NotifyType): string[] => {
    const sms = fillDlt(t, renderSms(t, vars).vars);
    const e = renderEmail(t, vars);
    return [sms, e.subject, e.text, e.html];
  };
  it("names no product, amount, patient or doctor, and has no number but the order number and AWB", () => {
    expect(products.length).toBeGreaterThan(0);
    for (const t of NOTIFY_TYPES) {
      for (const text of everything(t)) {
        const lower = text.toLowerCase();
        for (const p of products) {
          expect(lower, `${t}: ${p.name}`).not.toContain(p.name.toLowerCase());
          expect(lower, `${t}: ${p.slug}`).not.toContain(p.slug.toLowerCase());
          expect(lower, `${t}: ${p.familySlug}`).not.toContain(p.familySlug.toLowerCase());
        }
        expect(text, t).not.toContain("₹");
        expect(text, t).not.toMatch(/\bRs\b|\bINR\b/i);
        expect(lower, t).not.toMatch(/patient|doctor/);
        // Strip the order number, the AWB and the refund's "5-7 working days" (and the HTML's
        // tags): no other digit may remain.
        const rest = stripTags(text)
          .replaceAll(NUMBER, "")
          .replaceAll("DL1234567890", "")
          .replaceAll("5-7 working days", "");
        expect(rest, t).not.toMatch(/\d/);
      }
    }
  });
  it("makes no claim, offer or discount", () => {
    const texts = [
      ...SMS_TEMPLATES.map((t) => DLT_TEXT[t]),
      ...NOTIFY_TYPES.flatMap((t) => {
        const e = renderEmail(t, vars);
        return [e.subject, e.text, stripTags(e.html)];
      }),
    ];
    for (const text of texts) {
      expect(findClaims(text), text).toEqual([]);
      expect(text.toLowerCase(), text).not.toMatch(/offer|discount|sale/);
      expect(text, text).not.toContain("%");
    }
  });
  it("rx_approved says prescription only because an order with no Rx never gets it", () => {
    for (const from of ["placed", "on_hold"] as const) {
      expect(notifyTypeFor({ from, to: "confirmed", rxRequired: false })).toBeNull();
      expect(notifyTypeFor({ from, to: "confirmed", rxRequired: true })).toBe("rx_approved");
    }
  });
  it("order_placed names no prescription (an OTC-only order gets it too)", () => {
    expect(DLT_TEXT.order_placed.toLowerCase()).not.toMatch(/prescription|\brx\b|pharmacist/);
  });
  it("order_placed email names no prescription and promises no approval", () => {
    const e = renderEmail("order_placed", vars);
    for (const text of [e.subject, e.text, stripTags(e.html)]) {
      expect(text.toLowerCase()).not.toMatch(/prescription|\brx\b|pharmacist|approv/);
    }
  });
  it("does not assume a prescription on hold (an order with no Rx can be put on hold)", () => {
    // on_hold also fires when an order with no prescription is held, so no word of it
    // may mention one; the next step is the order page.
    const e = renderEmail("on_hold", vars);
    for (const text of [DLT_TEXT.on_hold, e.subject, e.text, stripTags(e.html)]) {
      expect(text.toLowerCase()).not.toMatch(/prescription|\brx\b|upload/);
    }
    expect(DLT_TEXT.on_hold).toContain("See what to do next");
  });
  it("a rejection names the prescription and the way to order again, never the reason or a pharmacist", () => {
    const e = renderEmail("rx_rejected", vars);
    expect(e.text).toContain("You can order again with a new prescription.");
    expect(`${DLT_TEXT.rx_rejected} ${e.text}`.toLowerCase()).not.toContain("pharmacist");
  });
});

describe("renderEnquiryEmail", () => {
  it("says a contact was removed when a privacy erase nulled it", () => {
    const { text, html } = renderEnquiryEmail({
      name: "Asha Verma",
      phone: null,
      email: "clinic@example.com",
      request: "Forty packs a month.",
      ref: "6761c0a5e3b2a1f0c9d8e7f6",
      createdAt: new Date("2026-12-17T05:00:00Z"),
    });
    expect(text).toContain("Phone: removed at that person’s request");
    expect(text).toContain("Ref: 6761c0a5e3b2a1f0c9d8e7f6");
    expect(html).toContain("Ref: 6761c0a5e3b2a1f0c9d8e7f6");
    expect(html).toContain("Email: clinic@example.com");
    expect(text).toContain("Sent: 17 Dec 2026, 10:30 am IST");
  });
});

describe("renderEnquiryAck", () => {
  it("greets by first name only and says what happens next, with customer care", () => {
    const { subject, text, html } = renderEnquiryAck({ name: "  Asha Verma " });
    expect(subject).toBe("We have received your bulk-order enquiry");
    expect(text).toContain("Hello Asha,");
    expect(text).not.toContain("Verma");
    expect(text).toContain("We will contact you on the mobile number or email address you gave.");
    expect(text).toContain("Customer care: aarvionpharmaceuticals@gmail.com, +91 99119 70955.");
    expect(text).not.toMatch(/9 AM|5 PM/);
    expect(text).toContain("If you did not send this enquiry, you can ignore this email.");
    expect(html).not.toMatch(/<a |<img|<script/);
    expect(findClaims(text)).toEqual([]);
  });

  it.each([
    "evil.example Buy",
    "https://evil.example x",
    "<b>Asha</b> V",
    "9876543210 A",
    "Win@once Now",
    `${"a".repeat(31)} B`,
  ])("drops a first word that is not a plain name: %s", (name) => {
    const { text, html } = renderEnquiryAck({ name });
    expect(text).toContain("Hello,");
    for (const out of [text, html]) expect(out).not.toContain(name.split(" ")[0]);
  });

  it.each(["Asha", "D’Souza", "O'Neil", "Anne-Marie", "आशा"])("keeps the name %s", (name) => {
    expect(renderEnquiryAck({ name }).text).toContain(`Hello ${name},`);
  });
});
