import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import { NOTIFY_TYPES, SMS_TEMPLATES, notifyTypeFor, orderLink } from "./rules";
import type { NotifyType, NotifyVars, SmsTemplate } from "./rules";
import { DLT_TEXT, SMS_VAR_ORDER, fillDlt, renderSms } from "./templates";

const APP = "https://shop.example.test";
const NUMBER = "AAR-2611-00042";
const vars: NotifyVars = {
  number: NUMBER,
  link: orderLink(APP, NUMBER),
  courier: "Delhivery",
  awb: "DL1234567890",
  trackingUrl: "https://track.example.test/DL1234567890",
};

describe("DLT_TEXT", () => {
  it("has the 8 registered texts, pinned word for word", () => {
    expect(DLT_TEXT).toEqual({
      otp: "{#var#} is your Aarvion login code. It expires in {#var#} minutes. Do not share it with anyone. - Aarvion",
      order_placed: "Aarvion: we have received your order {#var#}. Track it here: {#var#}",
      rx_approved:
        "Aarvion: your prescription for order {#var#} is approved and the order is confirmed. We will pack it next. Details: {#var#}",
      rx_rejected:
        "Aarvion: order {#var#} is on hold and needs your attention. See what to do next: {#var#}",
      shipped: "Aarvion: order {#var#} has shipped with {#var#}, AWB {#var#}. Details: {#var#}",
      delivered: "Aarvion: order {#var#} has been delivered. Details: {#var#}",
      cancelled: "Aarvion: order {#var#} is cancelled. Details: {#var#}",
      refunded:
        "Aarvion: the refund for order {#var#} has been processed. It can take 5-7 working days to reach your account. Details: {#var#}",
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
      rx_rejected: 1,
      shipped: 2,
      refunded: 2,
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

describe("privacy and claims", () => {
  const { products } = JSON.parse(readFileSync("data/products.json", "utf8")) as {
    products: { slug: string; name: string; familySlug: string }[];
  };
  const everything = (t: NotifyType): string[] => [fillDlt(t, renderSms(t, vars).vars)];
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
        // Strip the order number, the AWB and the refund's "5-7 working days": no other digit
        // may remain.
        const rest = text
          .replaceAll(NUMBER, "")
          .replaceAll("DL1234567890", "")
          .replaceAll("5-7 working days", "");
        expect(rest, t).not.toMatch(/\d/);
      }
    }
  });
  it("makes no claim, offer or discount", () => {
    const texts = SMS_TEMPLATES.map((t) => DLT_TEXT[t]);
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
  it("does not assume a prescription on hold (an order with no Rx can be put on hold)", () => {
    // rx_rejected also fires when an order with no prescription is held, so no word of it
    // may mention one; the next step is the order page.
    expect(DLT_TEXT.rx_rejected.toLowerCase()).not.toMatch(/prescription|\brx\b|upload/);
    expect(DLT_TEXT.rx_rejected).toContain("See what to do next");
  });
});
