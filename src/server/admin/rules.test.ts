import { describe, expect, it } from "vitest";
import { CANCEL_CODES } from "@/server/orders/orders";
import { ORDER_STATUSES } from "@/server/orders/status";
import { notifyVarsSchema, orderLink } from "@/server/notifications/rules";
import {
  istDayRange,
  MAX_MRP_PAISE,
  MRP_CONFIRM_RATIO,
  mrpNeedsConfirm,
  objectIdHex,
  RETURN_REASONS,
  RETURN_WINDOW_MS,
  returnWindow,
  RX_HOLD_REASON,
  rxRejectEffect,
  ShipInput,
  STAFF_CANCEL_CODES,
  STAFF_CANCEL_REASONS,
  STAFF_HOLD_REASONS,
  staffActions,
  staffCancelReasonsFor,
} from "./rules";

describe("reason lists", () => {
  it("has the Business values verbatim", () => {
    expect(STAFF_HOLD_REASONS).toEqual(["rx_query"]);
    expect(RX_HOLD_REASON).toEqual({
      rejected: "rx_rejected",
      revoked: "rx_revoked",
      notApproved: "prescription_not_approved",
    });
    expect(STAFF_CANCEL_CODES).toEqual(["customer_request", "out_of_stock", "undeliverable"]);
    expect(STAFF_CANCEL_REASONS).toEqual([
      "customer_request",
      "out_of_stock",
      "undeliverable",
      "prescription_not_approved",
      "payment_not_completed",
      "other",
    ]);
    expect(RETURN_REASONS).toEqual(["damaged", "wrong_item", "expired"]);
  });

  it("lets the order store take every staff cancel reason", () => {
    for (const reason of STAFF_CANCEL_REASONS) expect(CANCEL_CODES).toContain(reason);
  });
});

describe("ShipInput", () => {
  it("removes whitespace from the AWB and trims the courier", () => {
    const v = ShipInput.parse({ courier: " Blue Dart ", awb: "7743 2209 187" });
    expect(v).toEqual({ courier: "Blue Dart", awb: "77432209187" });
    expect(ShipInput.parse({ courier: "Blue Dart", awb: "\t77-43\n22 " }).awb).toBe("77-4322");
  });

  it("refuses a courier outside N's pattern", () => {
    for (const courier of ["O'Neil", "Blue\nDart", "a".repeat(31), "", "   ", "DHL/Express"]) {
      expect(ShipInput.safeParse({ courier, awb: "AWB1234" }).success, courier).toBe(false);
    }
    expect(ShipInput.safeParse({ courier: "a".repeat(30), awb: "AWB1234" }).success).toBe(true);
  });

  it("refuses an AWB outside N's pattern", () => {
    for (const awb of ["123", "AB_1234", "a".repeat(31), "AWB#1234", "   "]) {
      expect(ShipInput.safeParse({ courier: "DTDC", awb }).success, awb).toBe(false);
    }
  });

  it("takes only a plain https tracking link N can send", () => {
    const ok = (trackingUrl: string) =>
      ShipInput.safeParse({ courier: "DTDC", awb: "AWB1234", trackingUrl }).success;
    expect(ok("https://track.example.in/AWB1234")).toBe(true);
    expect(ok("http://track.example.in/AWB1234")).toBe(false);
    expect(ok("javascript:alert(1)")).toBe(false);
    expect(ok("https://user:pw@track.example.in/x")).toBe(false);
    expect(ok("HTTPS://track.example.in/x")).toBe(false);
    const base = "https://track.example.in/";
    expect(ok(base + "a".repeat(256 - base.length))).toBe(true);
    expect(ok(base + "a".repeat(257 - base.length))).toBe(false);
  });

  it("is strict", () => {
    expect(ShipInput.safeParse({ courier: "DTDC", awb: "AWB1234", note: "x" }).success).toBe(false);
  });

  // R1: one definition with N's NotifyVars. N9 drops a refused value silently, so a mismatch
  // would strip the AWB or the link from the customer's shipped message with no error.
  it("accepts only values N's NotifyVars accepts, for all three fields", () => {
    const app = "https://aarvion.example.in";
    const NotifyVars = notifyVarsSchema(app);
    const number = "AAR-2026-00001";
    const table = [
      { courier: "Blue Dart", awb: "7743 2209 187" },
      { courier: "  DTDC  ", awb: "D1234567" },
      { courier: "Delhivery", awb: "1234", trackingUrl: "https://www.delhivery.com/t/1234" },
      { courier: "A&B Couriers", awb: "AB-12-CD" },
      { courier: "Ecom Exp.", awb: "a".repeat(30) },
      { courier: "x", awb: "12 34 56 78 90" },
      { courier: "-", awb: "----" },
      { courier: "a".repeat(30), awb: "Z9Z9" },
      { courier: "India Post", awb: "EE123456789IN", trackingUrl: "https://a.in" },
      { courier: "Shadowfax", awb: "SF1", trackingUrl: `https://t.in/${"q".repeat(243)}` },
    ];
    let accepted = 0;
    for (const raw of table) {
      const parsed = ShipInput.safeParse(raw);
      if (!parsed.success) continue;
      accepted += 1;
      const vars = {
        number,
        link: orderLink(app, number),
        courier: parsed.data.courier,
        awb: parsed.data.awb,
        trackingUrl: parsed.data.trackingUrl ?? null,
      };
      expect(NotifyVars.safeParse(vars).success, JSON.stringify(raw)).toBe(true);
    }
    expect(accepted).toBe(9); // "SF1" is too short for both.
  });
});

describe("returnWindow", () => {
  const deliveredAt = new Date("2026-11-28T10:00:00Z");
  const now = new Date("2026-12-05T00:00:00Z");

  it("is open for exactly 48 hours after delivery, inclusive", () => {
    expect(RETURN_WINDOW_MS).toBe(172_800_000);
    const at = (iso: string) => returnWindow({ deliveredAt, reportedAt: new Date(iso), now });
    expect(at("2026-11-28T10:00:00Z")).toBe("ok");
    expect(at("2026-11-30T10:00:00Z")).toBe("ok");
    expect(at("2026-11-30T10:00:00.001Z")).toBe("window_closed");
    expect(at("2026-11-28T09:59:59.999Z")).toBe("reported_before_delivery");
  });

  it("refuses a report dated after now", () => {
    expect(
      returnWindow({
        deliveredAt,
        reportedAt: new Date("2026-11-29T10:00:00Z"),
        now: new Date("2026-11-29T09:00:00Z"),
      }),
    ).toBe("reported_in_future");
  });
});

describe("mrpNeedsConfirm", () => {
  it("asks for confirmation above a 25% change either way", () => {
    expect(MRP_CONFIRM_RATIO).toBe(0.25);
    expect(MAX_MRP_PAISE).toBe(10_000_000);
    expect(mrpNeedsConfirm(40000, 50000)).toBe(false);
    expect(mrpNeedsConfirm(40000, 50001)).toBe(true);
    expect(mrpNeedsConfirm(40000, 30000)).toBe(false);
    expect(mrpNeedsConfirm(40000, 29999)).toBe(true);
    expect(mrpNeedsConfirm(40000, 40000)).toBe(false);
  });

  it("asks when there is no positive starting MRP to compare with", () => {
    expect(mrpNeedsConfirm(0, 2100)).toBe(true);
  });
});

describe("rxRejectEffect", () => {
  it("cancels what still waits on the Rx, holds what was confirmed, and leaves the rest", () => {
    const by = Object.fromEntries(ORDER_STATUSES.map((s) => [s, rxRejectEffect(s)]));
    expect(by).toEqual({
      pending_payment: "cancel",
      placed: "cancel",
      on_hold: "cancel",
      confirmed: "hold",
      packed: "hold",
      shipped: null,
      delivered: null,
      cancelled: null,
    });
    expect(STAFF_CANCEL_REASONS).not.toContain("prescription_rejected"); // never by hand
  });
});

describe("staffCancelReasonsFor", () => {
  it("offers only out_of_stock on a packed order, and every staff reason before packing", () => {
    expect(staffCancelReasonsFor("packed")).toEqual(["out_of_stock"]);
    for (const s of ["pending_payment", "placed", "on_hold", "confirmed"] as const) {
      expect(staffCancelReasonsFor(s)).toEqual(STAFF_CANCEL_REASONS);
    }
  });
});

describe("staffActions", () => {
  const o = (status: (typeof ORDER_STATUSES)[number], method: "cod" | "prepaid" = "prepaid") => ({
    status,
    method,
    codCollectedAt: null,
  });

  it("maps the edges out of each status to the staff events", () => {
    expect(staffActions(o("pending_payment"))).toEqual(["cancel"]); // R18
    expect(staffActions(o("placed"))).toEqual(["confirm", "hold", "cancel"]);
    expect(staffActions(o("on_hold"))).toEqual(["confirm", "cancel"]);
    expect(staffActions(o("confirmed"))).toEqual(["pack", "hold", "cancel"]);
    expect(staffActions(o("packed"))).toEqual(["ship", "hold", "cancel"]);
    // The shipped order's cancel edge is the courier's return (D24 I2).
    expect(staffActions(o("shipped"))).toEqual(["deliver", "return_to_sender"]);
    expect(staffActions(o("cancelled"))).toEqual([]);
  });

  it("offers cod_collected only on a delivered COD order not yet collected", () => {
    expect(staffActions(o("delivered", "cod"))).toEqual(["cod_collected"]);
    expect(staffActions(o("delivered", "prepaid"))).toEqual([]);
    expect(
      staffActions({ status: "delivered", method: "cod", codCollectedAt: new Date(0) }),
    ).toEqual([]);
    expect(staffActions(o("shipped", "cod"))).toEqual(["deliver", "return_to_sender"]);
  });

  it("offers nothing for a status outside the table", () => {
    // @ts-expect-error a legacy status read from the DB
    expect(staffActions(o("returned"))).toEqual([]);
  });
});

describe("istDayRange", () => {
  it("is the IST calendar day containing now", () => {
    const r = istDayRange(new Date("2026-11-30T19:00:00Z"));
    expect(r.start.toISOString()).toBe("2026-11-30T18:30:00.000Z");
    expect(r.end.toISOString()).toBe("2026-12-01T18:30:00.000Z");
  });

  it("starts at the day's first instant and ends exclusive", () => {
    const start = new Date("2026-11-30T18:30:00Z");
    expect(istDayRange(start).start).toEqual(start);
    expect(istDayRange(new Date(start.getTime() - 1)).end).toEqual(start);
  });
});

describe("objectIdHex", () => {
  it("takes 24 lowercase hex characters only", () => {
    expect(objectIdHex.safeParse("65a1b2c3d4e5f60718293a4b").success).toBe(true);
    for (const bad of ["65A1B2C3D4E5F60718293A4B", "65a1b2c3", "65a1b2c3d4e5f60718293a4bz", ""]) {
      expect(objectIdHex.safeParse(bad).success, bad).toBe(false);
    }
  });
});
