import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { snapshotLines } from "./rules";
import type { OrderDoc } from "./orders";
import type { StatusHistoryEntry } from "./status";
import { rxListItem } from "../../../tests/helpers/rx-list-item";
import { pricedLine } from "../../../tests/helpers/cart";
import { itemsLabel, orderTimeline, toOrderSummary, toOrderView } from "./view";

const T0 = new Date("2026-11-16T05:00:00Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const NOW = at(600);

function order(over: Partial<OrderDoc> = {}): OrderDoc {
  const { lines, totals } = snapshotLines([pricedLine(2)]);
  return {
    _id: new ObjectId(),
    number: "AAR-2611-00042",
    userId: new ObjectId(),
    idempotencyKey: "k",
    cartRev: 1,
    status: "placed",
    lines,
    totals,
    address: {
      name: "Asha Rao",
      mobile: "9876543210",
      line1: "1 Test Street",
      line2: "Test Area",
      pincode: "400001",
      city: "Mumbai",
      state: "Maharashtra",
    },
    rxRequired: true,
    rxId: new ObjectId(),
    payment: {
      method: "cod",
      status: "pending",
      gatewayOrderId: null,
      paymentId: null,
      paidAt: null,
      codCollectedAt: null,
      refund: null,
    },
    cancel: null,
    shipment: null,
    statusHistory: [],
    createdAt: T0,
    updatedAt: T0,
    rev: 0,
    ...over,
  };
}
const h = (from: OrderDoc["status"], to: OrderDoc["status"], min: number): StatusHistoryEntry => ({
  from,
  to,
  at: at(min),
  by: "staff",
});
const states = (o: OrderDoc, rx = rxListItem()) =>
  orderTimeline(o, rx).map((s) => `${s.key}:${s.state}`);

describe("orderTimeline", () => {
  it.each([["confirmed"], ["confirmed", "packed"]] as const)(
    "cancelled after a revoke held it (from %s %s): the prescription is rejected, not approved",
    (...path) => {
      const moves = path.map((to, i) => h(i ? path[i - 1]! : "placed", to, i + 1));
      const from = path.at(-1)!;
      const o = order({
        status: "cancelled",
        cancel: { reason: "prescription_not_approved", note: null, by: "system" },
        statusHistory: [
          ...moves,
          { ...h(from, "on_hold", 10), reason: "rx_revoked" },
          h("on_hold", "cancelled", 20),
        ],
      });
      const steps = orderTimeline(o, null);
      expect(steps.map((s) => s.key)).toEqual(["placed", ...path, "rx", "cancelled"]);
      expect(steps.find((s) => s.key === "rx")).toMatchObject({
        state: "bad",
        rx: "rejected",
        at: at(10).toISOString(),
      });
    },
  );

  it("cancelled before shipping with no revoke keeps the approval it had", () => {
    const o = order({
      status: "cancelled",
      cancel: { reason: "ordered_by_mistake", note: null, by: "customer" },
      statusHistory: [h("placed", "confirmed", 1), h("confirmed", "cancelled", 2)],
    });
    expect(orderTimeline(o, null).find((s) => s.key === "rx")).toMatchObject({ rx: "approved" });
  });

  it("a placed COD order with a pending Rx waits at the Rx step", () => {
    const steps = orderTimeline(order(), rxListItem());
    expect(steps.map((s) => `${s.key}:${s.state}`)).toEqual([
      "placed:done",
      "rx:current",
      "confirmed:todo",
      "packed:todo",
      "shipped:todo",
      "delivered:todo",
    ]);
    expect(steps[0]!.at).toBe(T0.toISOString());
    expect(steps[1]).toMatchObject({ rx: "under_review", at: null });
  });

  it("a no-Rx order always has a current or bad step", () => {
    const placed = states(order({ rxRequired: false }));
    expect(placed).toEqual([
      "placed:done",
      "confirmed:current",
      "packed:todo",
      "shipped:todo",
      "delivered:todo",
    ]);
    const held = order({
      rxRequired: false,
      status: "on_hold",
      statusHistory: [h("placed", "on_hold", 5)],
    });
    expect(states(held)[1]).toBe("confirmed:bad");
  });

  it("a prepaid order awaiting payment is at the placed step", () => {
    const o = order({
      status: "pending_payment",
      payment: { ...order().payment, method: "prepaid" },
    });
    expect(states(o)[0]).toBe("placed:current");
    expect(states(o)[1]).toBe("rx:todo");
  });

  it("on hold marks the Rx step bad and rejected", () => {
    const o = order({ status: "on_hold", statusHistory: [h("placed", "on_hold", 5)] });
    const rx = orderTimeline(o, rxListItem({ status: "rejected" }))[1]!;
    expect(rx).toMatchObject({ state: "bad", rx: "rejected", at: at(5).toISOString() });
    expect(states(o).slice(2)).toEqual([
      "confirmed:todo",
      "packed:todo",
      "shipped:todo",
      "delivered:todo",
    ]);
  });

  it("confirmed makes the Rx approved and packing current", () => {
    const o = order({ status: "confirmed", statusHistory: [h("placed", "confirmed", 7)] });
    const steps = orderTimeline(o, rxListItem({ status: "approved" }));
    expect(steps.map((s) => `${s.key}:${s.state}`)).toEqual([
      "placed:done",
      "rx:done",
      "confirmed:done",
      "packed:current",
      "shipped:todo",
      "delivered:todo",
    ]);
    expect(steps[1]).toMatchObject({ rx: "approved", at: at(7).toISOString() });
  });

  it("shipped carries the courier and tracking link", () => {
    const trackingUrl = "https://track.example/t/1";
    const o = order({
      status: "shipped",
      shipment: { courier: "Delhivery", awb: "SECRETAWB9", trackingUrl },
      statusHistory: [
        h("placed", "confirmed", 7),
        h("confirmed", "packed", 20),
        h("packed", "shipped", 40),
      ],
    });
    const steps = orderTimeline(o, rxListItem({ status: "approved" }));
    const shipped = steps.find((s) => s.key === "shipped")!;
    expect(shipped).toMatchObject({
      state: "done",
      at: at(40).toISOString(),
      shipment: { courier: "Delhivery", trackingUrl },
    });
    expect(JSON.stringify(shipped)).not.toContain("SECRETAWB9");
    expect(steps.find((s) => s.key === "delivered")!.state).toBe("current");
  });

  it("an order its rejected prescription cancelled shows the Rx step as rejected then", () => {
    const o = order({
      status: "cancelled",
      cancel: { reason: "prescription_rejected", note: null, by: "staff" },
      statusHistory: [h("placed", "cancelled", 30)],
    });
    expect(orderTimeline(o, rxListItem()).map((s) => [s.key, s.state, s.rx, s.at])).toEqual([
      ["placed", "done", undefined, T0.toISOString()],
      ["rx", "bad", "rejected", at(30).toISOString()],
      ["cancelled", "bad", undefined, at(30).toISOString()],
    ]);
  });

  it("says when an order on hold is cancelled: 7 days after the hold, null otherwise", () => {
    const held = order({ status: "on_hold", statusHistory: [h("placed", "on_hold", 10)] });
    const ends = (o: OrderDoc) => toOrderView(o, rxListItem(), NOW, true, {}).holdEndsAt;
    expect(ends(held)).toBe(at(10 + 7 * 24 * 60).toISOString());
    expect(ends(order())).toBeNull();
  });

  it("an unpaid order can be paid, unless its prescription is rejected", () => {
    const o = order({ status: "pending_payment" });
    o.payment.method = "prepaid";
    const can = (status: "under_review" | "rejected") =>
      toOrderView(o, { ...rxListItem(), status }, NOW, true, {}).canPay;
    expect([can("under_review"), can("rejected")]).toEqual([true, false]);
  });

  it("orders a cancelled order's steps by time: confirmed, then the prescription rejected", () => {
    const o = order({
      status: "cancelled",
      cancel: { reason: "prescription_rejected", note: null, by: "staff" },
      statusHistory: [
        h("placed", "confirmed", 10),
        h("confirmed", "on_hold", 20),
        h("on_hold", "cancelled", 30),
      ],
    });
    expect(orderTimeline(o, rxListItem()).map((s) => s.key)).toEqual([
      "placed",
      "confirmed",
      "rx",
      "cancelled",
    ]);
  });

  it("a cancelled order ends at a bad cancelled step with no later steps", () => {
    const o = order({
      status: "cancelled",
      cancel: { reason: "change_items", note: null, by: "customer" },
      statusHistory: [
        h("placed", "confirmed", 7),
        { ...h("confirmed", "cancelled", 30), by: "customer" },
      ],
    });
    const steps = orderTimeline(o, rxListItem({ status: "approved" }));
    expect(steps.map((s) => `${s.key}:${s.state}`)).toEqual([
      "placed:done",
      "rx:done",
      "confirmed:done",
      "cancelled:bad",
    ]);
    expect(steps.at(-1)!.at).toBe(at(30).toISOString());
  });
});

describe("toOrderView", () => {
  const BOTH = {
    phone: "+917000000001",
    phoneVerifiedAt: T0,
    email: "asha@example.com",
    emailVerifiedAt: T0,
  };
  const view = (o: OrderDoc, online = true, user: Parameters<typeof toOrderView>[4] = BOTH) =>
    toOrderView(o, null, NOW, online, user);

  it("notify says which channels the customer has verified, and nothing else about them", () => {
    expect(view(order()).notify).toEqual({ sms: true, email: true });
    const phoneOnly = { phone: BOTH.phone, phoneVerifiedAt: T0, email: BOTH.email };
    expect(view(order(), true, phoneOnly).notify).toEqual({ sms: true, email: false });
    const emailOnly = { phone: BOTH.phone, email: BOTH.email, emailVerifiedAt: T0 };
    expect(view(order(), true, emailOnly).notify).toEqual({ sms: false, email: true });
    expect(view(order(), true, {}).notify).toEqual({ sms: false, email: false });
    const s = JSON.stringify(view(order()));
    expect(s).not.toContain("7000000001");
    expect(s).not.toContain("asha@example.com");
  });

  it("shows an approved return and whether its cash is back, never an open or refused one", () => {
    const ret = (over: object) =>
      view(
        order({
          status: "delivered",
          return: { reason: "damaged", note: "staff only", settledAt: null, ...over } as never,
        }),
      ).return;
    expect(view(order()).return).toBeNull();
    expect(ret({ status: "open" })).toBeNull();
    expect(ret({ status: "rejected" })).toBeNull();
    expect(ret({ status: "approved" })).toEqual({ settled: false });
    expect(ret({ status: "approved", settledAt: undefined })).toEqual({ settled: false });
    expect(ret({ status: "approved", settledAt: at(5) })).toEqual({ settled: true });
  });

  it("a cancel says who made it, whatever the reason code: staff and the system can use `other` too", () => {
    for (const by of ["customer", "staff", "system"] as const) {
      const v = view(order({ status: "cancelled", cancel: { reason: "other", note: null, by } }));
      expect(v.cancel).toEqual({ reason: "other", by });
    }
    expect(view(order()).cancel).toBeNull();
  });

  it("never sends the cancel note to the customer: it is staff-only (returns-flow ruling)", () => {
    const note = "Courier says the address was locked";
    const v = view(order({ status: "cancelled", cancel: { reason: "rto", note, by: "staff" } }));
    expect(v.cancel).toEqual({ reason: "rto", by: "staff" });
    expect(JSON.stringify(v)).not.toContain(note);
  });

  it("canCancel follows the customer cancel edges", () => {
    expect(view(order({ status: "confirmed" })).canCancel).toBe(true);
    expect(view(order({ status: "packed" })).canCancel).toBe(false);
    expect(view(order({ status: "shipped" })).canCancel).toBe(false);
  });

  it("canPay is prepaid, pending_payment and online enabled", () => {
    const pre = { ...order().payment, method: "prepaid" as const };
    const o = order({ status: "pending_payment", payment: pre });
    expect(view(o).canPay).toBe(true);
    expect(view(o, false).canPay).toBe(false);
    expect(view(order({ status: "pending_payment" })).canPay).toBe(false);
    expect(view({ ...o, status: "placed" }).canPay).toBe(false);
  });

  it("codCollected is a COD order whose cash staff recorded, as a flag only (V3 M1)", () => {
    const cod = order().payment;
    const collected = { ...cod, codCollectedAt: at(500) };
    expect(view(order({ status: "delivered", payment: collected })).payment.codCollected).toBe(
      true,
    );
    expect(view(order({ status: "delivered" })).payment.codCollected).toBe(false);
    const prepaid = { ...collected, method: "prepaid" as const, status: "paid" as const };
    expect(view(order({ payment: prepaid })).payment.codCollected).toBe(false);
    expect(JSON.stringify(view(order({ payment: collected })))).not.toContain(
      at(500).toISOString(),
    );
  });

  it("carries the stored snapshot, never gateway ids or other fields", () => {
    const o = order({
      cancel: { reason: "other", note: "n", by: "customer" },
      payment: { ...order().payment, gatewayOrderId: "order_SECRET1", paymentId: "pay_SECRET1" },
    });
    const v = view(o);
    expect(v.lines).toEqual(o.lines);
    expect(v.totals).toEqual(o.totals);
    expect(v.placedAt).toBe(T0.toISOString());
    expect(v.cancel).toEqual({ reason: "other", by: "customer" });
    expect(v.payment).toEqual({ method: "cod", status: "pending", codCollected: false });
    const s = JSON.stringify(v);
    for (const leak of ["SECRET1", String(o.userId), String(o.rxId), "idempotency"]) {
      expect(s).not.toContain(leak);
    }
  });
});

describe("itemsLabel", () => {
  it("adds the strips only where a pack holds several", () => {
    const line = { name: "Sacuwin 100", qty: 2 };
    expect(itemsLabel([{ ...line, stripsPerPack: 3 }])).toBe("Sacuwin 100 × 2 (6 strips)");
    expect(itemsLabel([line])).toBe("Sacuwin 100 × 2");
  });
});

describe("toOrderSummary", () => {
  it("labels two lines the way the prototype does", () => {
    const { lines, totals } = snapshotLines([
      pricedLine(2),
      pricedLine(1, {
        slug: "hyloage",
        name: "Hyloage Eye Drops",
        packLabel: "10 ml",
        mrpPaise: 30000,
      }),
    ]);
    const s = toOrderSummary(order({ lines, totals }));
    expect(s).toEqual({
      number: "AAR-2611-00042",
      status: "placed",
      placedAt: T0.toISOString(),
      itemsLabel: "Sacuwin 100 × 2 (6 strips), Hyloage Eye Drops × 1",
      packs: 3,
      payablePaise: totals.payablePaise,
    });
  });
});
