import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { orderViewOf, timelineOf } from "../../../tests/helpers/order-view";
import { OrderTimeline, safeHttps } from "./order-timeline";

const text = () => document.body.textContent ?? "";

function shipped(trackingUrl: string | null) {
  const order = orderViewOf("shipped", { canCancel: false });
  order.timeline = order.timeline.map((s) =>
    s.shipment ? { ...s, shipment: { courier: "Example Courier", trackingUrl } } : s,
  );
  return order;
}

describe("OrderTimeline", () => {
  it("lists the steps in order, with the current one marked and the rest 'not yet'", () => {
    render(<OrderTimeline order={orderViewOf("placed")} />);
    const items = [...document.querySelectorAll(".tl-item")];
    expect(items.map((i) => i.querySelector(".tl-title")?.textContent)).toEqual([
      "Order placed",
      "Pharmacist checking this order",
      "Order confirmed, not yet",
      "Packed, not yet",
      "Shipped, not yet",
      "Delivered, not yet",
    ]);
    expect(items[1]!.getAttribute("aria-current")).toBe("step");
    expect(items[0]!.className).toContain("is-done");
    expect(text()).toContain("Cash on delivery, ₹1,708");
  });

  it("marks an order on hold, and asks for no upload", () => {
    render(<OrderTimeline order={orderViewOf("on_hold")} />);
    const held = document.querySelector(".tl-item.is-hold");
    expect(held?.textContent).toContain("On hold: a question about your prescription");
    expect(held?.textContent).toContain("Contact customer care to settle it.");
    expect(held?.textContent).not.toMatch(/upload/i);
    expect(held?.getAttribute("aria-current")).toBe("step");
  });

  it("a shipped order links its https tracking page in a new tab", () => {
    render(<OrderTimeline order={shipped("https://track.example.com/EXC1")} />);
    const link = screen.getByRole("link", { name: "Track shipment" });
    expect(link).toHaveAttribute("href", "https://track.example.com/EXC1");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(text()).toContain("Example Courier");
    expect(text()).toContain("Shipped");
  });

  it("a cancelled order (returned to sender) names the courier but offers no tracking (returns ruling)", () => {
    const rto = shipped("https://track.example.com/EXC1");
    rto.status = "cancelled";
    render(<OrderTimeline order={rto} />);
    expect(screen.queryByRole("link", { name: "Track shipment" })).toBeNull();
    expect(text()).not.toContain("https://track.example.com/EXC1");
    expect(text()).toContain("Example Courier");
  });

  it("a tracking URL that is not https is text, never a link", () => {
    for (const url of ["http://track.example.com/EXC1", "javascript:alert(1)", "not a url"]) {
      document.body.innerHTML = "";
      render(<OrderTimeline order={shipped(url)} />);
      expect(screen.queryByRole("link")).toBeNull();
      expect(document.querySelector("a[href]")).toBeNull();
      expect(text()).toContain(url);
    }
    expect(safeHttps(null)).toBeNull();
    expect(safeHttps("https://x.example/a")).toBe("https://x.example/a");
  });

  it("shows times in IST", () => {
    render(<OrderTimeline order={orderViewOf("placed")} />);
    // 2026-12-10T05:12Z is 10:42 am in Asia/Kolkata
    expect(text()).toMatch(/10 Dec 2026, 10:42 am/);
  });

  const titles = () =>
    [...document.querySelectorAll(".tl-item")].map(
      (i) => i.querySelector(".tl-title")?.textContent,
    );
  const current = () => [...document.querySelectorAll('.tl-item[aria-current="step"]')];

  it("a packed order is not told it has shipped: the step in progress is not done", () => {
    // The server's own timeline for a packed order has `shipped` as its current step.
    const order = orderViewOf("packed", { canCancel: true });
    expect(order.timeline.map((s) => `${s.key}:${s.state}`)).toEqual([
      "placed:done",
      "rx:done",
      "confirmed:done",
      "packed:done",
      "shipped:current",
      "delivered:todo",
    ]);
    render(<OrderTimeline order={order} />);
    expect(titles()).toEqual([
      "Order placed",
      "Approved for this order",
      "Order confirmed",
      "Packed",
      "Shipped, in progress",
      "Delivered, not yet",
    ]);
    expect(text()).not.toMatch(/on its way/i);
    expect(current().map((i) => i.querySelector(".tl-title")?.textContent)).toEqual([
      "Shipped, in progress",
    ]);
    expect(document.querySelectorAll(".tl-item.is-done")).toHaveLength(4);
  });

  it("every step in progress reads as in progress, for each status the server can send", () => {
    const inProgress = (order: ReturnType<typeof orderViewOf>) => {
      document.body.innerHTML = "";
      render(<OrderTimeline order={order} />);
      return current().map((i) => i.querySelector(".tl-title")?.textContent);
    };
    expect(inProgress(orderViewOf("confirmed"))).toEqual(["Packed, in progress"]);
    expect(inProgress(orderViewOf("shipped"))).toEqual(["Delivered, in progress"]);
    const noRx = timelineOf("placed", { rxRequired: false });
    expect(inProgress(orderViewOf("placed", { timeline: noRx }))).toEqual([
      "Order confirmed, in progress",
    ]);
    // Waiting for payment and the prescription check have their own in-progress titles.
    expect(inProgress(orderViewOf("placed"))).toEqual(["Pharmacist checking this order"]);
    expect(inProgress(orderViewOf("pending_payment"))).toEqual(["Waiting for payment"]);
    // Nothing is current once the order is delivered.
    expect(inProgress(orderViewOf("delivered"))).toEqual([]);
  });

  it("says who cancelled from the order, not from the reason code", () => {
    const render1 = (cancel: NonNullable<ReturnType<typeof orderViewOf>["cancel"]>) => {
      document.body.innerHTML = "";
      render(<OrderTimeline order={orderViewOf("cancelled", { cancel })} />);
    };
    render1({ reason: "ordered_by_mistake", by: "customer" });
    expect(text()).toContain("Cancelled by you");
    expect(text()).toContain("Reason: I ordered by mistake.");
    // Staff can cancel with `other`, which is also a customer's code: never "by you".
    render1({ reason: "other", by: "staff" });
    expect(text()).not.toContain("Cancelled by you");
    expect(text()).not.toContain("Something else");
    expect(titles().at(-1)).toBe("Cancelled");
    render1({ reason: "other", by: "customer" });
    expect(text()).toContain("Cancelled by you");
    expect(text()).toContain("Reason: Something else.");
    render1({ reason: "payment_not_completed", by: "system" });
    expect(text()).toContain("The payment was not completed in time.");
    expect(text()).not.toContain("Cancelled by you");
    render1({ reason: "superseded", by: "system" });
    expect(text()).toContain("Replaced by a newer order");
    expect(text()).not.toContain("Cancelled by you");
  });

  it("says the prescription was not approved, why, and that the order was cancelled for it (build D4)", () => {
    const rx = orderViewOf("on_hold").rx;
    const cancel = { reason: "prescription_rejected", by: "staff" } as const;
    const timeline = orderViewOf("cancelled").timeline;
    const bad = { key: "rx", state: "bad", rx: "rejected", at: timeline.at(-1)!.at } as const;
    render(
      <OrderTimeline
        order={orderViewOf("cancelled", {
          rx,
          cancel,
          timeline: [timeline[0]!, bad, timeline.at(-1)!],
        })}
      />,
    );
    expect(titles()).toEqual(["Order placed", "Prescription not approved", "Cancelled"]);
    expect(text()).toContain("The prescription is more than 6 months old.");
    expect(text()).toContain("We couldn’t approve the prescription, so the order was cancelled.");
    expect(text()).not.toMatch(/on hold|pharmacist|prescription_rejected/i);
  });

  it("says why staff cancelled after packing: out of stock, or returned by the courier (D24 I2)", () => {
    const render1 = (reason: string) => {
      document.body.innerHTML = "";
      render(
        <OrderTimeline order={orderViewOf("cancelled", { cancel: { reason, by: "staff" } })} />,
      );
    };
    render1("out_of_stock");
    expect(titles().at(-1)).toBe("Cancelled");
    expect(text()).toContain("An item ran out of stock before the order could ship.");
    render1("rto");
    expect(titles().at(-1)).toBe("Cancelled");
    expect(text()).toContain("The courier could not deliver the order and returned it to us.");
    expect(text()).not.toMatch(/\brto\b|out_of_stock/);
  });

  it("never says money is still to pay when the payment is confirming or the order was cancelled unconfirmed", () => {
    const prepaid = { method: "prepaid", status: "pending", codCollected: false } as const;
    const first = () => document.querySelector(".tl-item .tl-text")?.textContent;
    const unpaid = orderViewOf("pending_payment", { payment: prepaid, canPay: true });
    const { unmount } = render(<OrderTimeline order={unpaid} />);
    expect(first()).toBe("₹1,708 to pay online");
    unmount();
    const r2 = render(<OrderTimeline order={unpaid} confirming />);
    expect(first()).toBe("The payment was sent. We’re waiting for the gateway to confirm it.");
    expect(text()).not.toMatch(/to pay/);
    r2.unmount();
    const cancelled = orderViewOf("cancelled", {
      payment: prepaid,
      cancel: { reason: "payment_not_completed", by: "system" },
    });
    render(<OrderTimeline order={cancelled} />);
    expect(first()).toBe(
      "If a payment has already been taken, it goes back to the account you paid from in 5–7 working days.",
    );
    expect(text()).not.toMatch(/to pay/);
  });
});
