import { describe, expect, it } from "vitest";
import {
  BACKOFF_MS,
  MAX_ATTEMPTS,
  NOTIFY_CHANNELS,
  NOTIFY_RATE,
  NOTIFY_TYPES,
  OUTBOX_TTL_MS,
  SEND_BATCH,
  SEND_LEASE_MS,
  SMS_TEMPLATES,
  TOTAL_SENDS,
  STALE_AFTER_MS,
  dedupeKey,
  notifyTypeFor,
  notifyVarsSchema,
  orderLink,
  retryAt,
  verifiedDestination,
} from "./rules";

describe("constants", () => {
  it("match the plan's business values", () => {
    expect(NOTIFY_TYPES).toEqual([
      "order_placed",
      "rx_approved",
      "rx_rejected",
      "shipped",
      "delivered",
      "cancelled",
      "refunded",
      "out_of_stock",
      "returned_to_sender",
      "on_hold",
    ]);
    expect(NOTIFY_CHANNELS).toEqual(["sms", "email"]);
    expect(SMS_TEMPLATES).toEqual(["otp", ...NOTIFY_TYPES]);
    expect(MAX_ATTEMPTS).toBe(5);
    expect(BACKOFF_MS).toEqual([60_000, 300_000, 900_000, 3_600_000, 14_400_000]);
    expect(SEND_LEASE_MS).toBe(60_000);
    expect(STALE_AFTER_MS).toBe(172_800_000);
    expect(OUTBOX_TTL_MS).toBe(7_776_000_000);
    expect(NOTIFY_RATE).toEqual({ limit: 10, windowMs: 3_600_000 });
    expect(SEND_BATCH).toBe(50);
  });
});

describe("notifyTypeFor", () => {
  it.each([
    [null, "placed", "order_placed"],
    ["pending_payment", "placed", "order_placed"],
    ["placed", "confirmed", "rx_approved"],
    ["on_hold", "confirmed", "rx_approved"],
    ["placed", "on_hold", "on_hold"],
    ["confirmed", "on_hold", "on_hold"],
    ["packed", "on_hold", "on_hold"],
    ["packed", "shipped", "shipped"],
    ["shipped", "delivered", "delivered"],
    ["placed", "cancelled", "cancelled"],
    ["on_hold", "cancelled", "cancelled"],
    ["confirmed", "cancelled", "cancelled"],
    // The two cancels after packing have their own words (D24 I2).
    ["packed", "cancelled", "out_of_stock"],
    ["shipped", "cancelled", "returned_to_sender"],
    ["pending_payment", "cancelled", null],
    ["confirmed", "packed", null],
    [null, "pending_payment", null],
  ] as const)("%s -> %s is %s", (from, to, expected) => {
    expect(notifyTypeFor({ from, to, rxRequired: true })).toBe(expected);
  });

  it("says why a rejected prescription cancelled an order, paid yet or not (build D4)", () => {
    for (const from of ["pending_payment", "placed", "on_hold"] as const) {
      expect(notifyTypeFor({ from, to: "cancelled", rxRequired: true, rxRejected: true })).toBe(
        "rx_rejected",
      );
    }
  });

  it("does not send rx_approved for an order with no prescription", () => {
    expect(notifyTypeFor({ from: "placed", to: "confirmed", rxRequired: false })).toBeNull();
    expect(notifyTypeFor({ from: "on_hold", to: "confirmed", rxRequired: false })).toBeNull();
    expect(notifyTypeFor({ from: "placed", to: "confirmed", rxRequired: true })).toBe(
      "rx_approved",
    );
  });
  it("leaves every other type alone whatever rxRequired is", () => {
    expect(notifyTypeFor({ from: null, to: "placed", rxRequired: false })).toBe("order_placed");
    expect(notifyTypeFor({ from: "packed", to: "shipped", rxRequired: false })).toBe("shipped");
    expect(notifyTypeFor({ from: "placed", to: "cancelled", rxRequired: false })).toBe("cancelled");
  });
  it("never notifies refunded: that is raised by enqueueRefunded, not a status change", () => {
    for (const to of ["pending_payment", "packed"] as const) {
      expect(notifyTypeFor({ from: null, to, rxRequired: true })).toBeNull();
    }
  });
});

describe("dedupeKey", () => {
  const orderId = "a".repeat(24);
  it("joins order, seq and channel", () => {
    expect(dedupeKey({ orderId, seq: 3, channel: "sms" })).toBe(`order:${orderId}:3:sms`);
    expect(dedupeKey({ orderId, seq: 0, channel: "email" })).toBe(`order:${orderId}:0:email`);
    expect(dedupeKey({ orderId, seq: "refund", channel: "email" })).toBe(
      `order:${orderId}:refund:email`,
    );
  });
  it("gives the COD placement its own key, never the statusHistory index 0 key", () => {
    const placed = dedupeKey({ orderId, seq: "placed", channel: "sms" });
    expect(placed).toBe(`order:${orderId}:placed:sms`);
    expect(placed).not.toBe(dedupeKey({ orderId, seq: 0, channel: "sms" }));
  });
  it("refuses a channel outside NOTIFY_CHANNELS at runtime", () => {
    const bad = (channel: string) => dedupeKey({ orderId, seq: 1, channel: channel as "sms" });
    expect(() => bad("push")).toThrow();
    expect(() => bad("sms:1")).toThrow();
    expect(() => bad("")).toThrow();
  });
  it("refuses an unknown string seq", () => {
    expect(() => dedupeKey({ orderId, seq: "0" as unknown as number, channel: "sms" })).toThrow();
    expect(() => dedupeKey({ orderId, seq: "x" as "refund", channel: "sms" })).toThrow();
  });
  it("refuses an id that is not 24 hex characters, or a bad seq", () => {
    expect(() => dedupeKey({ orderId: "xyz", seq: 1, channel: "sms" })).toThrow();
    expect(() => dedupeKey({ orderId: `${orderId}:1`, seq: 1, channel: "sms" })).toThrow();
    expect(() => dedupeKey({ orderId, seq: -1, channel: "sms" })).toThrow();
    expect(() => dedupeKey({ orderId, seq: 1.5, channel: "sms" })).toThrow();
    expect(() => dedupeKey({ orderId, seq: Number.NaN, channel: "sms" })).toThrow();
  });
});

describe("retryAt", () => {
  const t = new Date("2026-11-30T10:00:00.000Z");
  it("waits the backoff for the attempt just made", () => {
    expect(retryAt(0, t)).toEqual(new Date(t.getTime() + 60_000));
    expect(retryAt(1, t)).toEqual(new Date(t.getTime() + 300_000));
    expect(retryAt(4, t)).toEqual(new Date(t.getTime() + 4 * 3_600_000));
  });
  it("is null once the attempts are used up, and for a nonsense count", () => {
    expect(retryAt(5, t)).toBeNull();
    expect(retryAt(9, t)).toBeNull();
    expect(retryAt(-1, t)).toBeNull();
    expect(retryAt(1.5, t)).toBeNull();
    expect(retryAt(Number.NaN, t)).toBeNull();
  });
  it("drives five retries after the first send with the planned waits, then dead", () => {
    // N6's counter: `attempts` is incremented at claim (1 for the first send) and `retryAt` takes
    // the retries already made, `attempts - 1`. A failure on try k schedules the k-th retry.
    const minutes = [1, 5, 15, 60, 240];
    const waits: (number | null)[] = [];
    for (let attempts = 1; attempts <= MAX_ATTEMPTS + 1; attempts++) {
      const at = retryAt(attempts - 1, t);
      waits.push(at && (at.getTime() - t.getTime()) / 60_000);
    }
    expect(waits).toEqual([...minutes, null]);
    expect(TOTAL_SENDS).toBe(6);
  });
  it("does not mutate now", () => {
    retryAt(0, t);
    expect(t.toISOString()).toBe("2026-11-30T10:00:00.000Z");
  });
});

describe("verifiedDestination", () => {
  const at = new Date("2026-11-01T00:00:00.000Z");
  it("returns the phone only when it is verified", () => {
    expect(verifiedDestination({ phone: "+910000000000", phoneVerifiedAt: at }, "sms")).toBe(
      "+910000000000",
    );
    expect(verifiedDestination({ phone: "+910000000000" }, "sms")).toBeNull();
  });
  it("returns the email only when it is verified", () => {
    expect(verifiedDestination({ email: "a@example.com", emailVerifiedAt: at }, "email")).toBe(
      "a@example.com",
    );
    expect(verifiedDestination({ email: "a@example.com" }, "email")).toBeNull();
  });
  it("does not cross channels, and treats a missing or blank value as none", () => {
    const user = { phone: "+910000000000", phoneVerifiedAt: at };
    expect(verifiedDestination(user, "email")).toBeNull();
    expect(verifiedDestination({ phoneVerifiedAt: at }, "sms")).toBeNull();
    expect(verifiedDestination({ phone: "", phoneVerifiedAt: at }, "sms")).toBeNull();
    expect(verifiedDestination({}, "sms")).toBeNull();
  });
});

describe("notifyVarsSchema", () => {
  const APP = "https://shop.example.test";
  const NotifyVars = notifyVarsSchema(APP);
  const ok = {
    number: "AAR-2611-00042",
    link: "https://shop.example.test/order/AAR-2611-00042",
    courier: "Delhivery",
    awb: "DL1234567890",
    trackingUrl: "https://track.example.test/DL1234567890",
  };
  it("accepts a full and a minimal set", () => {
    expect(NotifyVars.parse(ok)).toEqual(ok);
    expect(NotifyVars.parse({ ...ok, courier: null, awb: null, trackingUrl: null })).toBeTruthy();
  });
  it("accepts only our own order page as the link", () => {
    const bad = (link: string) => NotifyVars.safeParse({ ...ok, link }).success;
    expect(bad("javascript:alert(1)")).toBe(false);
    expect(bad("http://shop.example.test/order/AAR-2611-00042")).toBe(false);
    expect(bad("https://evil.example.test/order/AAR-2611-00042")).toBe(false);
    expect(bad("https://shop.example.test.evil.test/order/AAR-2611-00042")).toBe(false);
    expect(bad("https://shop.example.test:8443/order/AAR-2611-00042")).toBe(false);
    expect(bad("https://user@shop.example.test/order/AAR-2611-00042")).toBe(false);
    expect(bad("https://shop.example.test/login")).toBe(false);
    expect(bad("https://shop.example.test/order/AAR-2611-99999")).toBe(false);
    expect(bad(orderLink(APP, "AAR-2611-00042"))).toBe(true);
  });
  it("reads the configured origin when the schema is built, not at import", () => {
    const other = notifyVarsSchema("https://other.example.test/");
    expect(other.safeParse(ok).success).toBe(false);
    expect(
      other.safeParse({ ...ok, link: "https://other.example.test/order/AAR-2611-00042" }).success,
    ).toBe(true);
  });
  // Ruling (N9 fix round 1, amends N1): http only on a loopback host and only outside production.
  const linkOn = (origin: string) => ({ ...ok, link: `${origin}/order/AAR-2611-00042` });
  it("accepts an http APP_URL on localhost, 127.0.0.1 or [::1] outside production", () => {
    for (const origin of ["http://localhost:3100", "http://127.0.0.1:3000", "http://[::1]:3000"]) {
      const s = notifyVarsSchema(origin, { production: false });
      expect(s.safeParse(linkOn(origin)).success).toBe(true);
      expect(s.safeParse(linkOn(origin.replace("http:", "https:"))).success).toBe(false);
    }
    const fallback = notifyVarsSchema(undefined, { production: false });
    expect(fallback.safeParse(linkOn("http://localhost:3000")).success).toBe(true);
    expect(fallback.safeParse(ok).success).toBe(false);
  });
  it("refuses an http APP_URL whose host is not loopback, even outside production", () => {
    for (const origin of [
      "http://shop.example.test",
      "http://localhost.evil.test",
      "http://10.0.0.1",
    ]) {
      expect(
        notifyVarsSchema(origin, { production: false }).safeParse(linkOn(origin)).success,
      ).toBe(false);
    }
  });
  it("refuses every http APP_URL in production, the localhost fallback included", () => {
    expect(
      notifyVarsSchema("http://localhost:3100", { production: true }).safeParse(
        linkOn("http://localhost:3100"),
      ).success,
    ).toBe(false);
    expect(
      notifyVarsSchema(undefined, { production: true }).safeParse(linkOn("http://localhost:3000"))
        .success,
    ).toBe(false);
    // Without the option the schema applies the production rule.
    expect(
      notifyVarsSchema("http://localhost:3100").safeParse(linkOn("http://localhost:3100")).success,
    ).toBe(false);
    expect(notifyVarsSchema(APP, { production: true }).safeParse(ok).success).toBe(true);
  });
  it("refuses an extra key such as items", () => {
    expect(NotifyVars.safeParse({ ...ok, items: ["x"] }).success).toBe(false);
  });
  it("refuses a javascript: or http: tracking URL", () => {
    expect(NotifyVars.safeParse({ ...ok, trackingUrl: "javascript:alert(1)" }).success).toBe(false);
    expect(
      NotifyVars.safeParse({ ...ok, trackingUrl: "http://track.example.test/x" }).success,
    ).toBe(false);
  });
  it("accepts only a plain https tracking URL: no userinfo, no oversized URL (M5)", () => {
    const bad = (trackingUrl: string) => NotifyVars.safeParse({ ...ok, trackingUrl }).success;
    expect(bad("https://user:pw@track.example.test/x")).toBe(false);
    expect(bad("https://user@track.example.test/x")).toBe(false);
    expect(bad("HTTP://track.example.test/x")).toBe(false);
    expect(bad(`https://track.example.test/${"a".repeat(300)}`)).toBe(false);
    expect(bad(`https://track.example.test/${"a".repeat(200)}`)).toBe(true);
    expect(bad("https://track.example.test/track?awb=DL1234567890")).toBe(true);
  });
  it("caps the link at 60 characters, the longest the SMS variable allows", () => {
    const long = (n: number) => `https://${"a".repeat(n)}.test/order/AAR-2611-00042`;
    const host = (link: string) => notifyVarsSchema(new URL(link).origin);
    const ok60 = long(60 - "https://.test/order/AAR-2611-00042".length);
    expect(ok60.length).toBe(60);
    expect(host(ok60).safeParse({ ...ok, link: ok60 }).success).toBe(true);
    const over = long(60 - "https://.test/order/AAR-2611-00042".length + 1);
    expect(host(over).safeParse({ ...ok, link: over }).success).toBe(false);
  });
  it("refuses a courier with markup or a newline", () => {
    expect(NotifyVars.safeParse({ ...ok, courier: "<b>Evil</b>" }).success).toBe(false);
    expect(NotifyVars.safeParse({ ...ok, courier: "Blue\nDart" }).success).toBe(false);
    expect(NotifyVars.safeParse({ ...ok, courier: "Blue Dart\n" }).success).toBe(false);
  });
  it("refuses a bad AWB and a short or malformed order number", () => {
    expect(NotifyVars.safeParse({ ...ok, awb: "ab" }).success).toBe(false);
    expect(NotifyVars.safeParse({ ...ok, awb: "AB 12 34" }).success).toBe(false);
    expect(NotifyVars.safeParse({ ...ok, number: "AAR-26-1" }).success).toBe(false);
  });
  it("requires every key (null, not missing)", () => {
    const rest: Record<string, unknown> = { ...ok };
    delete rest.awb;
    expect(NotifyVars.safeParse(rest).success).toBe(false);
  });
});

describe("orderLink", () => {
  it("joins the app URL and the order number", () => {
    expect(orderLink("https://shop.example.test", "AAR-2611-00042")).toBe(
      "https://shop.example.test/order/AAR-2611-00042",
    );
  });
  it("drops a trailing slash and falls back to localhost", () => {
    expect(orderLink("https://shop.example.test/", "AAR-2611-00042")).toBe(
      "https://shop.example.test/order/AAR-2611-00042",
    );
    expect(orderLink(undefined, "AAR-2611-00042")).toBe(
      "http://localhost:3000/order/AAR-2611-00042",
    );
  });
  it("builds from the APP_URL origin, so a path, query or userinfo in it is ignored (M2)", () => {
    expect(orderLink("https://shop.example.test/store/", "AAR-2611-00042")).toBe(
      "https://shop.example.test/order/AAR-2611-00042",
    );
    expect(orderLink("https://shop.example.test:8443/a?b=1#c", "AAR-2611-00042")).toBe(
      "https://shop.example.test:8443/order/AAR-2611-00042",
    );
  });
  it("always agrees with notifyVarsSchema for the same APP_URL (M2)", () => {
    for (const app of [
      "https://shop.example.test",
      "https://shop.example.test/",
      "https://shop.example.test/store",
      "https://Shop.Example.test:8443/x/y/",
      "http://localhost:3100",
      undefined,
    ]) {
      const vars = {
        number: "AAR-2611-00042",
        link: orderLink(app, "AAR-2611-00042"),
        courier: null,
        awb: null,
        trackingUrl: null,
      };
      const schema = notifyVarsSchema(app, { production: false });
      expect(schema.safeParse(vars).success, String(app)).toBe(true);
    }
  });
});
