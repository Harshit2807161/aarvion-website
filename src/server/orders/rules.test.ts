import { describe, expect, it } from "vitest";
import { istMidnight } from "@/server/prescriptions/validity";
import type { PricedLine } from "@/server/cart/service";
import {
  CANCEL_NOTE_MAX,
  CANCEL_REASONS,
  CAPTURE_CHECK_AFTER_MS,
  COD_LIMIT_PAISE,
  CUSTOMER_CANCELLABLE,
  ON_HOLD_TTL_MS,
  PENDING_PAYMENT_TTL_MS,
  canCustomerCancel,
  paymentOptions,
  pickText,
  reorderQty,
  rxNeeded,
  rxUsableAt,
  snapshotLines,
} from "./rules";
import { LATE_CANCEL_REASON, ORDER_EDGES, ORDER_STATUSES } from "./status";

describe("constants", () => {
  it("holds the business values verbatim", () => {
    expect(COD_LIMIT_PAISE).toBe(500_000);
    expect(PENDING_PAYMENT_TTL_MS).toBe(60 * 60 * 1000);
    expect(CAPTURE_CHECK_AFTER_MS).toBe(15 * 60 * 1000);
    expect(ON_HOLD_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
    expect(CANCEL_NOTE_MAX).toBe(500);
    expect([...CANCEL_REASONS]).toEqual([
      "ordered_by_mistake",
      "change_items",
      "change_address",
      "prescription_changed",
      "other",
    ]);
  });
});

describe("paymentOptions", () => {
  it("allows COD at exactly the limit", () => {
    expect(paymentOptions({ payablePaise: 500_000, onlineEnabled: false })).toEqual({
      online: false,
      cod: { allowed: true, reason: null },
    });
  });
  it("refuses COD one paisa over, and offers online only when enabled", () => {
    expect(paymentOptions({ payablePaise: 500_001, onlineEnabled: false })).toEqual({
      online: false,
      cod: { allowed: false, reason: "over_limit" },
    });
    expect(paymentOptions({ payablePaise: 500_001, onlineEnabled: true }).online).toBe(true);
  });
});

describe("rxNeeded", () => {
  it("is true when any line needs an Rx", () => {
    expect(rxNeeded([{ rxRequired: false }, { rxRequired: true }])).toBe(true);
    expect(rxNeeded([{ rxRequired: false }])).toBe(false);
    expect(rxNeeded([])).toBe(false);
  });
});

describe("rxUsableAt", () => {
  const rxDate = istMidnight("2026-05-28");
  const createdAt = rxDate;
  const approved = { status: "approved", rxDate, validUntil: null, createdAt } as const;
  it("is ok up to the last millisecond of the sixth month, expired from the instant after", () => {
    expect(rxUsableAt(approved, new Date("2026-11-27T18:29:59.999Z"))).toBe("ok");
    expect(rxUsableAt(approved, new Date("2026-11-27T18:30:00.000Z"))).toBe("rx_expired");
  });
  it("treats pending as usable for 180 days after the upload, then as expired", () => {
    const pending = { status: "pending", rxDate: null, validUntil: null, createdAt } as const;
    const end = createdAt.getTime() + 180 * 86_400_000;
    expect(rxUsableAt(pending, new Date(end - 1))).toBe("ok");
    expect(rxUsableAt(pending, new Date(end))).toBe("rx_expired");
  });
  it("treats rejected as rejected, whatever its age", () => {
    const at = new Date("2026-11-27T18:30:00.000Z");
    const rejected = { status: "rejected", rxDate, validUntil: null, createdAt } as const;
    expect(rxUsableAt(rejected, at)).toBe("rx_rejected");
  });
});

describe("snapshotLines", () => {
  const image = { src: "/p.webp", alt: "pack" } as unknown as PricedLine["image"];
  const base = { packLabel: "100 ml", rxRequired: false, image } as const;
  const lines = [
    { ...base, slug: "sacuwin-100", name: "Sacuwin", mrpPaise: 40700, qty: 2 },
    { ...base, slug: "hyloage", name: "Hyloage", mrpPaise: 42500, qty: 1 },
  ] as unknown as PricedLine[];
  it("freezes the unit price and totals the order", () => {
    const r = snapshotLines(lines);
    expect(r.lines.map((l) => l.unitPaise)).toEqual([28400, 29700]);
    expect(r.lines[0]).toEqual({
      slug: "sacuwin-100",
      name: "Sacuwin",
      packLabel: "100 ml",
      rxRequired: false,
      stripsPerPack: 1,
      mrpPaise: 40700,
      unitPaise: 28400,
      qty: 2,
      image,
    });
    expect(r.totals.payablePaise).toBe(86500);
    expect(r.totals.discountPaise).toBe(37400);
  });
});

describe("pickText", () => {
  const strip = { packLabel: "Strip of 10 tablets" };
  it("counts strips, not packs, so the packer never ships 2 strips for 2 packs of 3", () => {
    expect(pickText({ ...strip, stripsPerPack: 3, qty: 2 })).toBe("6 strips (60 tablets)");
    expect(pickText({ ...strip, stripsPerPack: 1, qty: 1 })).toBe("1 strip (10 tablets)");
  });
  it("reads an order placed before packs as single strips", () => {
    expect(pickText({ ...strip, qty: 2 })).toBe("2 strips (20 tablets)");
  });
  it("counts bottles by the label", () => {
    expect(pickText({ packLabel: "10 ml", stripsPerPack: 1, qty: 2 })).toBe("2 × 10 ml");
  });
});

describe("reorderQty", () => {
  const was = { packLabel: "Strip of 10 tablets", stripsPerPack: 3, qty: 2 };
  it("is the same number when the pack has not changed", () => {
    expect(reorderQty(was, "Strip of 10 tablets")).toBe(2);
    expect(reorderQty({ packLabel: "10 ml", qty: 2 }, "10 ml")).toBe(2);
  });
  it("matches tablets for single strips ordered before packs, rounding up", () => {
    const single = { packLabel: "Strip of 10 tablets" };
    expect(reorderQty({ ...single, qty: 3 }, "Strip of 10 tablets")).toBe(1);
    expect(reorderQty({ ...single, qty: 4 }, "Strip of 10 tablets")).toBe(2);
    expect(reorderQty({ packLabel: "Strip of 7 tablets", qty: 1 }, "Strip of 10 tablets")).toBe(1);
  });
});

describe("pickText", () => {
  const strip = { packLabel: "Strip of 10 tablets" };
  it("counts strips, not packs, so the packer never ships 2 strips for 2 packs of 3", () => {
    expect(pickText({ ...strip, stripsPerPack: 3, qty: 2 })).toBe("6 strips (60 tablets)");
    expect(pickText({ ...strip, stripsPerPack: 1, qty: 1 })).toBe("1 strip (10 tablets)");
  });
  it("reads an order placed before packs as single strips", () => {
    expect(pickText({ ...strip, qty: 2 })).toBe("2 strips (20 tablets)");
  });
  it("counts bottles by the label", () => {
    expect(pickText({ packLabel: "10 ml", stripsPerPack: 1, qty: 2 })).toBe("2 × 10 ml");
  });
});

describe("reorderQty", () => {
  it("is the same number when the pack has not changed", () => {
    expect(reorderQty({ packLabel: "Strip of 10 tablets", qty: 3 }, "Strip of 10 tablets")).toBe(3);
    expect(reorderQty({ packLabel: "10 ml", qty: 2 }, "10 ml")).toBe(2);
  });
  it("matches tablets when the pack sold then was larger, and never rounds down to none", () => {
    const was = { packLabel: "Strip of 10 tablets", stripsPerPack: 3 };
    expect(reorderQty({ ...was, qty: 1 }, "Strip of 10 tablets")).toBe(3);
    expect(reorderQty({ packLabel: "Strip of 7 tablets", qty: 1 }, "Strip of 10 tablets")).toBe(1);
  });
});

describe("customer cancel", () => {
  it("stops at packing", () => {
    expect(canCustomerCancel("packed")).toBe(false);
    expect(canCustomerCancel("confirmed")).toBe(true);
  });
  it("is exactly the statuses with a cancel edge, less the staff-only late cancels", () => {
    const withEdge = ORDER_STATUSES.filter(
      (s) => ORDER_EDGES[s].includes("cancelled") && !Object.hasOwn(LATE_CANCEL_REASON, s),
    );
    expect([...CUSTOMER_CANCELLABLE].sort()).toEqual([...withEdge].sort());
  });
});
