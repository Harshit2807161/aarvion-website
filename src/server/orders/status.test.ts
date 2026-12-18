import { describe, expect, it } from "vitest";
import {
  LATE_CANCEL_REASON,
  ORDER_EDGES,
  ORDER_STATUSES,
  initialStatus,
  transition,
  type OrderEvent,
  type OrderForTransition,
  type OrderStatus,
  type PaymentStatus,
} from "./status";
import type { RxSnapshot } from "@/server/prescriptions/validity";

const d = (s: string) => new Date(s);
const at = d("2026-11-16T07:00:00Z");
const ctx = { at, by: "staff" } as const;
const sys = { at, by: "system" } as const;

const happy = (status: OrderStatus): OrderForTransition & { rx: RxSnapshot } => ({
  status,
  createdAt: d("2026-11-16T06:00:00Z"),
  paymentMethod: "prepaid",
  paymentStatus: "paid",
  rx: { status: "approved", rxDate: d("2026-11-01T18:30:00Z"), validUntil: null },
});

const EVENT_FOR: Partial<Record<OrderStatus, OrderEvent>> = {
  placed: { type: "payment_captured" },
  confirmed: { type: "confirm" },
  on_hold: { type: "hold", reason: "Rx unreadable" },
  packed: { type: "pack" },
  shipped: { type: "ship", awb: "AWB123", courier: "Delhivery" },
  delivered: { type: "deliver" },
  cancelled: { type: "cancel", reason: "Ordered by mistake" },
};

describe("ORDER_EDGES", () => {
  it("matches the spec table exactly", () => {
    expect(ORDER_EDGES).toEqual({
      pending_payment: ["placed", "cancelled"],
      placed: ["confirmed", "on_hold", "cancelled"],
      on_hold: ["confirmed", "cancelled"],
      confirmed: ["packed", "on_hold", "cancelled"],
      packed: ["shipped", "on_hold", "cancelled"],
      shipped: ["delivered", "cancelled"],
      delivered: [],
      cancelled: [],
    });
  });

  it("lists the 8 statuses", () => {
    expect([...ORDER_STATUSES]).toEqual([
      "pending_payment",
      "placed",
      "confirmed",
      "packed",
      "shipped",
      "delivered",
      "on_hold",
      "cancelled",
    ]);
  });
});

describe("all 64 from/to pairs", () => {
  const pairs = ORDER_STATUSES.flatMap((from) => ORDER_STATUSES.map((to) => [from, to] as const));
  it.each(pairs)("%s -> %s", (from, to) => {
    const allowed = ORDER_EDGES[from].includes(to);
    // A cancel after packing takes its one reason (D24 I2).
    const late = to === "cancelled" && Object.hasOwn(LATE_CANCEL_REASON, from);
    const event: OrderEvent | undefined = late
      ? { type: "cancel", reason: LATE_CANCEL_REASON[from as keyof typeof LATE_CANCEL_REASON] }
      : EVENT_FOR[to];
    if (!event) {
      // pending_payment is only ever an initial status.
      expect(to).toBe("pending_payment");
      expect(allowed).toBe(false);
      return;
    }
    const r = transition(happy(from), event, to === "placed" ? sys : ctx);
    expect(r.ok).toBe(allowed);
    if (r.ok) {
      expect(r.to).toBe(to);
      // The fixture is paid: hold flags the refund, cancel refunds; both carry a reason.
      const hasReason = to === "on_hold" || to === "cancelled";
      expect(r.effects).toEqual(
        to === "on_hold" ? ["flag_refund"] : to === "cancelled" ? ["refund"] : [],
      );
      expect("reason" in r.entry).toBe(hasReason);
    } else expect(r.error).toBe("invalid_transition");
  });
});

describe("initialStatus", () => {
  it("maps payment method", () => {
    expect(initialStatus("prepaid")).toBe("pending_payment");
    expect(initialStatus("cod")).toBe("placed");
  });
});

describe("confirm guards", () => {
  const confirm: OrderEvent = { type: "confirm" };
  it("rejects a pending Rx", () => {
    const o = { ...happy("placed"), rx: { ...happy("placed").rx, status: "pending" as const } };
    expect(transition(o, confirm, ctx)).toEqual({ ok: false, error: "rx_not_valid" });
  });
  it("rejects an Rx older than 6 months on the order date", () => {
    const o = {
      ...happy("placed"),
      rx: { status: "approved" as const, rxDate: d("2026-04-30T18:30:00Z"), validUntil: null },
    };
    expect(transition(o, confirm, ctx)).toEqual({ ok: false, error: "rx_not_valid" });
  });
  it("rejects an Rx valid at order creation but expired at ctx.at", () => {
    const o = {
      ...happy("placed"),
      createdAt: d("2026-11-10T06:00:00Z"),
      rx: {
        status: "approved" as const,
        rxDate: d("2026-11-01T18:30:00Z"),
        validUntil: d("2026-11-12T00:00:00Z"),
      },
    };
    expect(transition(o, confirm, { at: d("2026-11-20T06:00:00Z"), by: "staff" })).toEqual({
      ok: false,
      error: "rx_not_valid",
    });
    expect(transition(o, confirm, { at: d("2026-11-11T06:00:00Z"), by: "staff" }).ok).toBe(true);
  });
  it("allows COD with pending payment", () => {
    const o = {
      ...happy("placed"),
      paymentMethod: "cod" as const,
      paymentStatus: "pending" as const,
    };
    expect(transition(o, confirm, ctx).ok).toBe(true);
  });
  it("on_hold prepaid refunded needs payment", () => {
    const o = { ...happy("on_hold"), paymentStatus: "refunded" as const };
    expect(transition(o, confirm, ctx)).toEqual({ ok: false, error: "payment_required" });
  });
  it("prepaid unpaid needs payment", () => {
    const o = { ...happy("placed"), paymentStatus: "pending" as const };
    expect(transition(o, confirm, ctx)).toEqual({ ok: false, error: "payment_required" });
  });
  it("reports rx_not_valid before payment_required", () => {
    const o = {
      ...happy("placed"),
      paymentStatus: "pending" as const,
      rx: { ...happy("placed").rx, status: "rejected" as const },
    };
    expect(transition(o, confirm, ctx)).toEqual({ ok: false, error: "rx_not_valid" });
  });
});

describe("ship guards", () => {
  const ship = (over: Partial<Extract<OrderEvent, { type: "ship" }>> = {}): OrderEvent => ({
    type: "ship",
    awb: "AWB123",
    courier: "Delhivery",
    ...over,
  });
  it.each([
    ["empty awb", { awb: "" }],
    ["blank awb", { awb: "  " }],
    ["empty courier", { courier: "" }],
    ["blank courier", { courier: "  " }],
  ])("%s -> awb_required", (_n, over) => {
    expect(transition(happy("packed"), ship(over), ctx)).toEqual({
      ok: false,
      error: "awb_required",
    });
  });
  it("re-checks the Rx", () => {
    const o = { ...happy("packed"), rx: { ...happy("packed").rx, status: "rejected" as const } };
    expect(transition(o, ship(), ctx)).toEqual({ ok: false, error: "rx_not_valid" });
  });
  it("re-checks payment", () => {
    const o = { ...happy("packed"), paymentStatus: "refunded" as const };
    expect(transition(o, ship(), ctx)).toEqual({ ok: false, error: "payment_required" });
  });
  it("accepts an optional trackingUrl", () => {
    expect(transition(happy("packed"), ship({ trackingUrl: "https://t.example/1" }), ctx).ok).toBe(
      true,
    );
  });
});

describe("reason guards", () => {
  it.each(["hold", "cancel"] as const)("%s needs a 1..500 char reason", (type) => {
    for (const reason of ["", "   ", "x".repeat(501)]) {
      expect(transition(happy("placed"), { type, reason }, ctx)).toEqual({
        ok: false,
        error: "reason_required",
      });
    }
    expect(transition(happy("placed"), { type, reason: "x".repeat(500) }, ctx).ok).toBe(true);
  });
  it("checks the edge before the reason", () => {
    expect(transition(happy("shipped"), { type: "cancel", reason: "" }, ctx)).toEqual({
      ok: false,
      error: "invalid_transition",
    });
  });
});

describe("cancels after packing (D24 I2)", () => {
  const cod = (status: OrderStatus): OrderForTransition => ({
    ...happy(status),
    paymentMethod: "cod",
    paymentStatus: "pending",
  });
  it("names one reason for each: out_of_stock from packed, rto from shipped", () => {
    expect(LATE_CANCEL_REASON).toEqual({ packed: "out_of_stock", shipped: "rto" });
    expect(Object.isFrozen(LATE_CANCEL_REASON)).toBe(true);
  });
  it("lets staff cancel a packed order out_of_stock and a shipped one rto, refunding a paid one", () => {
    for (const [from, reason] of [
      ["packed", "out_of_stock"],
      ["shipped", "rto"],
    ] as const) {
      const paid = transition(happy(from), { type: "cancel", reason }, ctx);
      expect(paid).toEqual({
        ok: true,
        to: "cancelled",
        entry: { from, to: "cancelled", at, by: "staff", reason },
        effects: ["refund"],
      });
      const r = transition(cod(from), { type: "cancel", reason }, ctx);
      expect(r.ok && r.effects).toEqual([]);
    }
  });
  it("refuses any other reason, and the customer and the system, with invalid_transition", () => {
    for (const [from, reason, other] of [
      ["packed", "out_of_stock", "rto"],
      ["shipped", "rto", "out_of_stock"],
    ] as const) {
      for (const r of [other, "other", "customer_request", "x"]) {
        expect(transition(happy(from), { type: "cancel", reason: r }, ctx)).toEqual({
          ok: false,
          error: "invalid_transition",
        });
      }
      for (const by of ["customer", "system"] as const) {
        expect(transition(happy(from), { type: "cancel", reason }, { at, by })).toEqual({
          ok: false,
          error: "invalid_transition",
        });
      }
    }
  });
  it("refuses rto before shipping: only a shipped order comes back from the courier", () => {
    for (const from of ["pending_payment", "placed", "on_hold", "confirmed"] as const) {
      expect(transition(happy(from), { type: "cancel", reason: "rto" }, ctx)).toEqual({
        ok: false,
        error: "invalid_transition",
      });
      expect(transition(happy(from), { type: "cancel", reason: "out_of_stock" }, ctx).ok).toBe(
        true,
      );
    }
  });
  it("judges neither the Rx nor the payment: a lapsed Rx does not keep a parcel from coming back", () => {
    const lapsed = {
      ...happy("shipped"),
      rx: { status: "approved" as const, rxDate: d("2025-01-01T00:00:00Z"), validUntil: null },
    };
    expect(transition(lapsed, { type: "cancel", reason: "rto" }, ctx).ok).toBe(true);
  });
});

describe("refund effects", () => {
  it("hold on a paid prepaid order flags the refund", () => {
    const r = transition(happy("placed"), { type: "hold", reason: "Rx unreadable" }, ctx);
    expect(r.ok && r.effects).toEqual(["flag_refund"]);
  });
  it("cancel from confirmed, paid refunds", () => {
    const r = transition(happy("confirmed"), { type: "cancel", reason: "x" }, ctx);
    expect(r.ok && r.effects).toEqual(["refund"]);
  });
  it("cancel of COD has no effects", () => {
    const o = {
      ...happy("placed"),
      paymentMethod: "cod" as const,
      paymentStatus: "pending" as const,
    };
    const r = transition(o, { type: "cancel", reason: "x" }, ctx);
    expect(r.ok && r.effects).toEqual([]);
  });
  it("cancel from pending_payment has no effects", () => {
    const o = { ...happy("pending_payment"), paymentStatus: "pending" as const };
    const r = transition(o, { type: "cancel", reason: "x" }, ctx);
    expect(r.ok && r.effects).toEqual([]);
  });
  it("non-refunding transitions have no effects", () => {
    const r = transition(happy("placed"), { type: "confirm" }, ctx);
    expect(r.ok && r.effects).toEqual([]);
  });
});

describe("actors", () => {
  it("hold is staff or system (an Rx found rejected as an order goes live), never the customer", () => {
    const o = { ...happy("placed"), paymentMethod: "cod" as const };
    const hold: OrderEvent = { type: "hold", reason: "x" };
    expect(transition(o, hold, { at, by: "customer" })).toEqual({
      ok: false,
      error: "forbidden_actor",
    });
    expect(transition(o, hold, ctx).ok).toBe(true);
    expect(transition(o, hold, sys).ok).toBe(true);
  });
  it.each(["confirm", "pack", "deliver"] as const)("%s by system is forbidden", (type) => {
    const from = { confirm: "placed", pack: "confirmed", deliver: "shipped" } as const;
    expect(transition(happy(from[type]), { type }, { at, by: "system" })).toEqual({
      ok: false,
      error: "forbidden_actor",
    });
  });
  it("payment_captured is system only", () => {
    const o = { ...happy("pending_payment"), paymentStatus: "pending" as const };
    expect(transition(o, { type: "payment_captured" }, ctx)).toEqual({
      ok: false,
      error: "forbidden_actor",
    });
    expect(transition(o, { type: "payment_captured" }, sys).ok).toBe(true);
  });
  it("customer may cancel from confirmed but not from packed", () => {
    const by = { at, by: "customer" } as const;
    expect(transition(happy("confirmed"), { type: "cancel", reason: "x" }, by).ok).toBe(true);
    expect(transition(happy("packed"), { type: "cancel", reason: "x" }, by)).toEqual({
      ok: false,
      error: "invalid_transition",
    });
  });
  it("checks the edge before the actor, and the actor before the guards", () => {
    expect(
      transition(happy("shipped"), { type: "hold", reason: "x" }, { at, by: "customer" }),
    ).toEqual({
      ok: false,
      error: "invalid_transition",
    });
    expect(
      transition(happy("placed"), { type: "hold", reason: "" }, { at, by: "customer" }),
    ).toEqual({
      ok: false,
      error: "forbidden_actor",
    });
  });
});

describe("every event x actor cell, from every status", () => {
  // Written out independently of ACTORS and ORDER_EDGES: changing either must fail here.
  const ACTOR_LIST = ["customer", "staff", "system"] as const;
  const ALLOWED: Record<OrderEvent["type"], readonly (typeof ACTOR_LIST)[number][]> = {
    payment_captured: ["system"],
    confirm: ["staff"],
    hold: ["staff", "system"],
    pack: ["staff"],
    ship: ["staff"],
    deliver: ["staff"],
    cancel: ["customer", "staff", "system"],
  };
  const FROM: Record<OrderEvent["type"], readonly OrderStatus[]> = {
    payment_captured: ["pending_payment"],
    confirm: ["placed", "on_hold"],
    hold: ["placed", "confirmed", "packed"],
    pack: ["confirmed"],
    ship: ["packed"],
    deliver: ["shipped"],
    cancel: ["pending_payment", "placed", "on_hold", "confirmed"],
  };
  const EVENTS: Record<OrderEvent["type"], OrderEvent> = {
    payment_captured: { type: "payment_captured" },
    confirm: { type: "confirm" },
    hold: { type: "hold", reason: "r" },
    pack: { type: "pack" },
    ship: { type: "ship", awb: "A", courier: "C" },
    deliver: { type: "deliver" },
    cancel: { type: "cancel", reason: "r" },
  };
  const cells = ORDER_STATUSES.flatMap((status) =>
    (Object.keys(EVENTS) as OrderEvent["type"][]).flatMap((type) =>
      ACTOR_LIST.map((by) => [status, type, by] as const),
    ),
  );
  it("covers 8 statuses x 7 events x 3 actors", () => expect(cells).toHaveLength(168));
  it.each(cells)("%s + %s by %s", (status, type, by) => {
    const r = transition(happy(status), EVENTS[type], { at, by });
    if (!FROM[type].includes(status)) expect(r).toEqual({ ok: false, error: "invalid_transition" });
    else if (!ALLOWED[type].includes(by))
      expect(r).toEqual({ ok: false, error: "forbidden_actor" });
    else expect(r.ok).toBe(true);
  });
});

describe("effects across payment states", () => {
  const order = (status: OrderStatus, paymentStatus: PaymentStatus) => ({
    ...happy(status),
    paymentStatus,
  });
  const effectsOf = (o: OrderForTransition, e: OrderEvent) => {
    const r = transition(o, e, ctx);
    return r.ok ? r.effects : r.error;
  };
  it.each([
    ["pending", []],
    ["paid", ["flag_refund"]],
    ["refund_pending", []],
    ["refunded", []],
  ] as const)("hold with %s", (ps, want) => {
    expect(effectsOf(order("placed", ps), { type: "hold", reason: "r" })).toEqual(want);
  });
  it.each([
    ["pending", []],
    ["paid", ["refund"]],
    ["refund_pending", ["refund"]],
    ["refunded", []],
  ] as const)("cancel with %s", (ps, want) => {
    expect(effectsOf(order("on_hold", ps), { type: "cancel", reason: "r" })).toEqual(want);
  });
  it.each([
    ["pending", "payment_required"],
    ["paid", []],
    ["refund_pending", ["unflag_refund"]],
    ["refunded", "payment_required"],
  ] as const)("confirm from on_hold with %s", (ps, want) => {
    expect(effectsOf(order("on_hold", ps), { type: "confirm" })).toEqual(want);
  });
});

describe("deferred refund", () => {
  const held = { ...happy("on_hold"), paymentStatus: "refund_pending" as const };
  it("cancel of a refund_pending order refunds", () => {
    const r = transition(held, { type: "cancel", reason: "x" }, ctx);
    expect(r.ok && r.effects).toEqual(["refund"]);
  });
  it("confirm from on_hold with refund_pending unflags the refund", () => {
    const r = transition(held, { type: "confirm" }, ctx);
    expect(r.ok && r.effects).toEqual(["unflag_refund"]);
  });
  it("ship with refund_pending needs payment", () => {
    const packed = { ...held, status: "packed" as const };
    expect(transition(packed, { type: "ship", awb: "A", courier: "C" }, ctx)).toEqual({
      ok: false,
      error: "payment_required",
    });
  });
  it("confirm with refund_pending outside on_hold needs payment", () => {
    expect(transition({ ...held, status: "placed" }, { type: "confirm" }, ctx)).toEqual({
      ok: false,
      error: "payment_required",
    });
  });
});

describe("no Rx on the order", () => {
  const cod = (status: OrderStatus) => ({
    ...happy(status),
    paymentMethod: "cod" as const,
    paymentStatus: "pending" as const,
    rx: null,
  });
  it("confirm and pack skip the Rx guard", () => {
    expect(transition(cod("placed"), { type: "confirm" }, ctx).ok).toBe(true);
    expect(transition(cod("confirmed"), { type: "pack" }, ctx).ok).toBe(true);
  });
  it("ship with an AWB passes for COD", () => {
    expect(transition(cod("packed"), { type: "ship", awb: "A", courier: "C" }, ctx).ok).toBe(true);
  });
});

describe("history entry and purity", () => {
  it("records the cancel entry", () => {
    const r = transition(
      happy("placed"),
      { type: "cancel", reason: "Ordered by mistake" },
      { at, by: "customer" },
    );
    expect(r.ok && r.entry).toEqual({
      from: "placed",
      to: "cancelled",
      at,
      by: "customer",
      reason: "Ordered by mistake",
    });
  });
  it("omits reason for events without one", () => {
    const r = transition(happy("placed"), { type: "confirm" }, ctx);
    expect(r.ok && r.entry).not.toHaveProperty("reason");
  });
  it("does not mutate the order, including its Date fields", () => {
    const o = happy("placed");
    const before = structuredClone(o);
    transition(o, { type: "confirm" }, ctx);
    transition(o, { type: "hold", reason: "r" }, ctx);
    expect(o).toEqual(before);
  });
  it("stores the trimmed reason", () => {
    const r = transition(happy("placed"), { type: "cancel", reason: "  spaced  " }, ctx);
    expect(r.ok && r.entry.reason).toBe("spaced");
  });
  it("fails closed on an unknown status", () => {
    const o = { ...happy("placed"), status: "bogus" as OrderStatus };
    expect(transition(o, { type: "confirm" }, ctx)).toEqual({
      ok: false,
      error: "invalid_transition",
    });
    expect(transition(o, { type: "toString" } as unknown as OrderEvent, ctx).ok).toBe(false);
  });
  it("freezes the edge table and its arrays", () => {
    expect(Object.isFrozen(ORDER_EDGES)).toBe(true);
    for (const list of Object.values(ORDER_EDGES)) expect(Object.isFrozen(list)).toBe(true);
  });
  it("checks the edge before any guard", () => {
    // Shipped cannot be held; the empty reason and lapsed Rx must not mask that.
    const o = { ...happy("shipped"), rx: { ...happy("shipped").rx, status: "rejected" as const } };
    expect(transition(o, { type: "hold", reason: "" }, ctx)).toEqual({
      ok: false,
      error: "invalid_transition",
    });
    expect(transition(o, { type: "confirm" }, ctx)).toEqual({
      ok: false,
      error: "invalid_transition",
    });
  });
});

describe("Rx is judged at ctx.at on the Rx currently attached", () => {
  // Rx dated 1 May 2026 IST expires 1 Nov 2026 IST (exclusive).
  const rxMay = {
    status: "approved" as const,
    rxDate: d("2026-04-30T18:30:00Z"),
    validUntil: null,
  };
  const created = d("2026-10-20T06:00:00Z");
  const validNow = { at: d("2026-10-25T06:00:00Z"), by: "staff" } as const;
  const expiredNow = { at: d("2026-11-16T06:00:00Z"), by: "staff" } as const;
  const ship: OrderEvent = { type: "ship", awb: "A1", courier: "C" };
  const events: [OrderStatus, OrderEvent][] = [
    ["placed", { type: "confirm" }],
    ["confirmed", { type: "pack" }],
    ["packed", ship],
  ];

  it.each(events)("%s: Rx valid at creation but expired at ctx.at -> rx_not_valid", (from, ev) => {
    const o = { ...happy(from), createdAt: created, rx: rxMay };
    expect(transition(o, ev, validNow).ok).toBe(true);
    expect(transition(o, ev, expiredNow)).toEqual({ ok: false, error: "rx_not_valid" });
  });

  it("replacement Rx dated after createdAt, valid at ctx.at: confirm from on_hold is ok (I2)", () => {
    const o = {
      ...happy("on_hold"),
      createdAt: d("2026-11-16T06:00:00Z"),
      rx: { status: "approved" as const, rxDate: d("2026-11-17T18:30:00Z"), validUntil: null },
    };
    const r = transition(o, { type: "confirm" }, { at: d("2026-11-19T06:00:00Z"), by: "staff" });
    expect(r.ok && r.to).toBe("confirmed");
  });

  it("replacement Rx dated after createdAt, valid at ctx.at: ship from packed is ok (I1)", () => {
    const o = {
      ...happy("packed"),
      createdAt: d("2026-11-16T06:00:00Z"),
      rx: { status: "approved" as const, rxDate: d("2026-11-17T18:30:00Z"), validUntil: null },
    };
    expect(transition(o, ship, { at: d("2026-11-19T06:00:00Z"), by: "staff" }).ok).toBe(true);
  });

  it("packed with a lapsed Rx can be held with a reason, then cancelled (I1)", () => {
    const packed = { ...happy("packed"), createdAt: created, rx: rxMay };
    expect(transition(packed, ship, expiredNow)).toEqual({ ok: false, error: "rx_not_valid" });
    const held = transition(packed, { type: "hold", reason: "Rx lapsed" }, expiredNow);
    expect(held.ok && held.to).toBe("on_hold");
    expect(held.ok && held.effects).toEqual(["flag_refund"]);
    expect(
      transition({ ...packed, status: "on_hold" }, { type: "cancel", reason: "x" }, expiredNow).ok,
    ).toBe(true);
    expect(transition(packed, { type: "hold", reason: " " }, expiredNow)).toEqual({
      ok: false,
      error: "reason_required",
    });
  });

  it("hold on a COD packed order emits no refund", () => {
    const o = {
      ...happy("packed"),
      paymentMethod: "cod" as const,
      paymentStatus: "pending" as const,
    };
    const r = transition(o, { type: "hold", reason: "Rx lapsed" }, ctx);
    expect(r.ok && r.effects).toEqual([]);
  });

  it("keeps precedence awb_required -> rx_not_valid -> payment_required", () => {
    const o = {
      ...happy("packed"),
      createdAt: created,
      rx: rxMay,
      paymentStatus: "refunded" as const,
    };
    expect(transition(o, { type: "ship", awb: "", courier: "C" }, expiredNow)).toEqual({
      ok: false,
      error: "awb_required",
    });
    expect(transition(o, ship, expiredNow)).toEqual({ ok: false, error: "rx_not_valid" });
    expect(transition(o, ship, validNow)).toEqual({ ok: false, error: "payment_required" });
  });

  it("pack does not require payment", () => {
    const o = { ...happy("confirmed"), paymentStatus: "refunded" as const };
    expect(transition(o, { type: "pack" }, ctx).ok).toBe(true);
  });
});
