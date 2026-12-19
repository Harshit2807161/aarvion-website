import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import {
  CheckBlockedActions,
  failureText,
  RefundBlockedActions,
  ReturnDecision,
  SaidLine,
  SimpleAction,
  useAct,
  type Act,
  type QueueRow,
} from "./queue-actions";

const NO_FLAGS = {
  checkBlocked: false,
  refundBlocked: null,
  codToCollect: false,
  codCollected: false,
  returnOpen: false,
};
const ROW: QueueRow = {
  number: "AAR-2026-00041",
  rev: 7,
  method: "prepaid",
  paymentStatus: "paid",
  payablePaise: 129900,
  flags: NO_FLAGS,
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
function mockApi(status = 200, body: unknown = { order: {}, refund: null }) {
  const fn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
    json(status, body),
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}
const posts = (fn: ReturnType<typeof mockApi>) =>
  fn.mock.calls.map((c) => ({ url: c[0], body: JSON.parse(String(c[1]!.body)) as unknown }));

const reload = vi.fn();
/** A group of buttons as a queue section holds them: one `useAct`, its answer line. */
function Group({ children }: { children: (act: Act) => ReactNode }) {
  const act = useAct(reload);
  return (
    <div>
      <SaidLine said={act.said} />
      {children(act)}
    </div>
  );
}
const flush = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
async function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
  await flush();
}
/** Presses `label`, then Confirm when it asks. */
async function confirm(label: string) {
  await click(label);
  if (screen.queryByRole("button", { name: "Confirm" })) await click("Confirm");
}

beforeEach(() => {
  vi.useFakeTimers();
  reload.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("asking first", () => {
  it("Cancel unpaid sends nothing until Confirm, then sends once and reloads", async () => {
    const fn = mockApi(200, { outcome: "cancelled", order: {} });
    render(<Group>{(a) => <CheckBlockedActions row={ROW} act={a} />}</Group>);
    await click("Cancel unpaid");
    expect(fn).not.toHaveBeenCalled();
    expect(screen.getByRole("group")).toHaveTextContent("This cannot be undone.");
    const yes = screen.getByRole("button", { name: "Confirm" });
    fireEvent.click(yes);
    fireEvent.click(yes);
    await flush();
    expect(posts(fn)).toEqual([
      {
        url: "/api/admin/orders/AAR-2026-00041/payment-check",
        body: { action: "cancel_unpaid", expectedRev: 7 },
      },
    ]);
    expect(screen.getByRole("status")).toHaveTextContent("Order cancelled as unpaid.");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("Not now closes the question and sends nothing", async () => {
    const fn = mockApi();
    render(<Group>{(a) => <CheckBlockedActions row={ROW} act={a} />}</Group>);
    await click("Cancel unpaid");
    await click("Not now");
    expect(screen.queryByRole("group")).toBeNull();
    expect(fn).not.toHaveBeenCalled();
  });

  it("Check again says what the server found", async () => {
    const fn = mockApi(200, { outcome: "mismatch", order: {} });
    render(<Group>{(a) => <CheckBlockedActions row={ROW} act={a} />}</Group>);
    await click("Check again");
    expect(posts(fn)[0]!.body).toEqual({ action: "recheck", expectedRev: 7 });
    expect(screen.getByRole("status")).toHaveTextContent(/listed under Payment mismatches/);
  });
});

describe("blocked refunds", () => {
  it("offers Retry refund for rejected and payments_disabled, and no refund id field", () => {
    mockApi();
    for (const refundBlocked of ["rejected", "payments_disabled"] as const) {
      const { unmount } = render(
        <Group>
          {(a) => (
            <RefundBlockedActions row={{ ...ROW, flags: { ...NO_FLAGS, refundBlocked } }} act={a} />
          )}
        </Group>,
      );
      expect(screen.getByRole("button", { name: "Retry refund" })).toBeInTheDocument();
      expect(screen.queryByLabelText("Razorpay refund id")).toBeNull();
      unmount();
    }
  });

  it("never offers Retry refund for already_refunded or amount_mismatch", () => {
    mockApi();
    for (const refundBlocked of ["already_refunded", "amount_mismatch"] as const) {
      const { unmount } = render(
        <Group>
          {(a) => (
            <RefundBlockedActions row={{ ...ROW, flags: { ...NO_FLAGS, refundBlocked } }} act={a} />
          )}
        </Group>,
      );
      expect(screen.queryByRole("button", { name: "Retry refund" })).toBeNull();
      expect(screen.getByRole("button", { name: "Mark refunded" })).toBeInTheDocument();
      unmount();
    }
  });

  it("Mark refunded refuses a malformed id, then asks first, naming the id, the amount and the message", async () => {
    const fn = mockApi();
    const row = { ...ROW, flags: { ...NO_FLAGS, refundBlocked: "already_refunded" as const } };
    render(<Group>{(a) => <RefundBlockedActions row={row} act={a} />}</Group>);
    const input = screen.getByLabelText("Razorpay refund id");
    fireEvent.change(input, { target: { value: "pay_123" } });
    await click("Mark refunded");
    expect(fn).not.toHaveBeenCalled();
    expect(input).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(input, { target: { value: " rfnd_Abc123 " } });
    await click("Mark refunded");
    expect(fn).not.toHaveBeenCalled();
    const ask = screen.getByRole("group");
    expect(ask).toHaveTextContent("rfnd_Abc123");
    expect(ask).toHaveTextContent("₹1,299");
    expect(ask).toHaveTextContent("the customer gets a message");
    await click("Confirm");
    expect(posts(fn)).toEqual([
      {
        url: "/api/admin/orders/AAR-2026-00041/refund",
        body: { action: "mark_refunded", refundId: "rfnd_Abc123", expectedRev: 7 },
      },
    ]);
    expect(screen.getByRole("status")).toHaveTextContent("Recorded as refunded.");
  });

  it.each([
    ["processed", "Refunded."],
    ["requested", "Refund sent to Razorpay."],
    ["blocked", "Razorpay refused the refund again."],
    ["failed", "The refund will be retried automatically."],
    ["not_due", "The refund was not sent now. Open the order to see why."],
  ])("Retry refund answered %s says so", async (refund, text) => {
    mockApi(200, { order: {}, refund });
    const row = { ...ROW, flags: { ...NO_FLAGS, refundBlocked: "rejected" as const } };
    render(<Group>{(a) => <RefundBlockedActions row={row} act={a} />}</Group>);
    await confirm("Retry refund");
    expect(screen.getByRole("status")).toHaveTextContent(text);
  });
});

describe("server refusals, each in its own words", () => {
  const blocked = (refundBlocked: "rejected" | "already_refunded") => ({
    ...ROW,
    flags: { ...NO_FLAGS, refundBlocked },
  });
  it.each([
    ["check", 409, "payment_captured", "Razorpay shows a captured payment on this order"],
    ["check", 503, "gateway_unavailable", "Razorpay could not be reached. Nothing was changed."],
    ["retry", 409, "stale", "This order changed while you were looking at it"],
    ["retry", 429, "rate_limited", "Too many changes in a short time"],
    ["mark", 409, "refund_not_found", "Razorpay has no refund with this id for this payment."],
    ["mark", 409, "refund_not_processed", "Razorpay has not finished this refund yet."],
    ["settle", 409, "not_settleable", "This return has no cash to hand back."],
    ["settle", 0, "network", "Check your connection"],
    ["check", 0, "network", "Check your connection"],
  ] as const)("%s answered %i %s", async (what, status, error, text) => {
    const fn =
      status === 0
        ? vi.fn(async () => {
            throw new TypeError("offline");
          })
        : mockApi(status, { error });
    vi.stubGlobal("fetch", fn);
    render(
      <Group>
        {(a) =>
          what === "check" ? (
            <CheckBlockedActions row={ROW} act={a} />
          ) : what === "settle" ? (
            <SimpleAction row={ROW} act={a} kind="settle" />
          ) : (
            <RefundBlockedActions
              row={blocked(what === "retry" ? "rejected" : "already_refunded")}
              act={a}
            />
          )
        }
      </Group>,
    );
    if (what === "mark") {
      fireEvent.change(screen.getByLabelText("Razorpay refund id"), {
        target: { value: "rfnd_1" },
      });
      await confirm("Mark refunded");
    } else {
      await confirm(
        {
          check: "Cancel unpaid",
          retry: "Retry refund",
          settle: "Mark cash handed back",
        }[what],
      );
    }
    expect(fn).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent(text);
    // A refusal that may mean the order moved reloads; one where nothing changed does not.
    expect(reload).toHaveBeenCalledTimes(status === 409 ? 1 : 0);
  });
});

describe("the question itself", () => {
  it("Escape closes it, sends nothing and gives focus back to the button", async () => {
    const fn = mockApi();
    const row = { ...ROW, flags: { ...NO_FLAGS, refundBlocked: "already_refunded" as const } };
    render(<Group>{(a) => <RefundBlockedActions row={row} act={a} />}</Group>);
    fireEvent.change(screen.getByLabelText("Razorpay refund id"), { target: { value: "rfnd_1" } });
    await click("Mark refunded");
    fireEvent.keyDown(screen.getByRole("group"), { key: "Escape" });
    await flush();
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.getByRole("button", { name: "Mark refunded" })).toHaveFocus();
    expect(fn).not.toHaveBeenCalled();
  });

  it("checks the refund id again on Confirm: an id changed after the question opened is not sent", async () => {
    const fn = mockApi();
    const row = { ...ROW, flags: { ...NO_FLAGS, refundBlocked: "already_refunded" as const } };
    render(<Group>{(a) => <RefundBlockedActions row={row} act={a} />}</Group>);
    const input = screen.getByLabelText("Razorpay refund id");
    fireEvent.change(input, { target: { value: "rfnd_1" } });
    await click("Mark refunded");
    fireEvent.change(input, { target: { value: "oops" } });
    await click("Confirm");
    expect(fn).not.toHaveBeenCalled();
    expect(input).toHaveAttribute("aria-invalid", "true");
  });

  it("on amount_mismatch, names the payment Razorpay captured, not the order total", async () => {
    mockApi();
    const row = { ...ROW, flags: { ...NO_FLAGS, refundBlocked: "amount_mismatch" as const } };
    render(<Group>{(a) => <RefundBlockedActions row={row} act={a} />}</Group>);
    fireEvent.change(screen.getByLabelText("Razorpay refund id"), { target: { value: "rfnd_1" } });
    await click("Mark refunded");
    const ask = screen.getByRole("group");
    expect(ask).not.toHaveTextContent("₹1,299");
    expect(ask).toHaveTextContent("the whole payment Razorpay captured");
    expect(ask).toHaveTextContent("the customer gets a message");
  });
});

describe("the questions name what is at stake", () => {
  it("Retry refund and Approve and refund state the amount", async () => {
    mockApi();
    const row = { ...ROW, flags: { ...NO_FLAGS, refundBlocked: "rejected" as const } };
    const { unmount } = render(<Group>{(a) => <RefundBlockedActions row={row} act={a} />}</Group>);
    await click("Retry refund");
    expect(screen.getByRole("group")).toHaveTextContent("₹1,299");
    unmount();
    render(<Group>{(a) => <ReturnDecision row={ROW} act={a} />}</Group>);
    await click("Approve and refund");
    expect(screen.getByRole("group")).toHaveTextContent("₹1,299");
  });

  it("the hold says a paid order's refund waits and the order is cancelled after 7 days", async () => {
    mockApi();
    render(<Group>{(a) => <SimpleAction row={ROW} act={a} kind="hold" />}</Group>);
    await click("Put on hold: Prescription query");
    expect(screen.getByRole("group")).toHaveTextContent(/refund waits/);
    expect(screen.getByRole("group")).toHaveTextContent(/7 days/);
  });

  it("the hold of an unpaid COD order says there is nothing to refund (V3 m6)", async () => {
    mockApi();
    const cod: QueueRow = { ...ROW, method: "cod", paymentStatus: "pending" };
    render(<Group>{(a) => <SimpleAction row={cod} act={a} kind="hold" />}</Group>);
    await click("Put on hold: Prescription query");
    expect(screen.getByRole("group")).toHaveTextContent(/nothing to refund/);
    expect(screen.getByRole("group")).not.toHaveTextContent(/refund waits|cancelled and refunded/);
  });

  it("a 401 says the session ended, not the connection", () => {
    expect(failureText(401, "unauthenticated")).toMatch(/signed out/);
  });
});

describe("returns, COD cash and the lapsed-Rx hold", () => {
  it("approves an online return with a refund and says the refund's outcome", async () => {
    const fn = mockApi(200, { order: {}, refund: "requested" });
    render(<Group>{(a) => <ReturnDecision row={ROW} act={a} />}</Group>);
    expect(screen.queryByRole("button", { name: /COD/ })).toBeNull();
    await confirm("Approve and refund");
    expect(posts(fn)).toEqual([
      {
        url: "/api/admin/orders/AAR-2026-00041/return",
        body: { action: "approve", expectedRev: 7 },
      },
    ]);
    expect(screen.getByRole("status")).toHaveTextContent("Refund sent to Razorpay.");
  });

  it("approves a COD return outside the app, and rejects", async () => {
    const fn = mockApi();
    render(<Group>{(a) => <ReturnDecision row={{ ...ROW, method: "cod" }} act={a} />}</Group>);
    expect(screen.queryByRole("button", { name: "Approve and refund" })).toBeNull();
    await confirm("Approve (COD, refund outside the app)");
    expect(screen.getByRole("status")).toHaveTextContent("Hand the cash back");
    await confirm("Reject");
    expect(posts(fn).map((p) => p.body)).toEqual([
      { action: "approve", expectedRev: 7 },
      { action: "reject", expectedRev: 7 },
    ]);
  });

  it.each([
    ["codCollected", "Mark COD collected", "actions", { action: "cod_collected" }],
    ["settle", "Mark cash handed back", "return", { action: "settle" }],
    ["hold", "Put on hold: Prescription query", "actions", { action: "hold", reason: "rx_query" }],
  ] as const)("%s sends its own action with the row's rev", async (kind, label, tail, body) => {
    const fn = mockApi();
    render(<Group>{(a) => <SimpleAction row={ROW} act={a} kind={kind} />}</Group>);
    await confirm(label);
    expect(posts(fn)).toEqual([
      { url: `/api/admin/orders/AAR-2026-00041/${tail}`, body: { ...body, expectedRev: 7 } },
    ]);
  });

  it("says nothing it may not claim", async () => {
    mockApi();
    render(
      <Group>
        {(a) => (
          <>
            <ReturnDecision row={ROW} act={a} />
          </>
        )}
      </Group>,
    );
    await click("Approve and refund");
    expect(findClaims(document.body.textContent ?? "")).toEqual([]);
  });
});

describe("copy of the blocked-refund question", () => {
  it("says nothing it may not claim either", async () => {
    mockApi();
    const row = { ...ROW, flags: { ...NO_FLAGS, refundBlocked: "already_refunded" as const } };
    render(<Group>{(a) => <RefundBlockedActions row={row} act={a} />}</Group>);
    fireEvent.change(screen.getByLabelText("Razorpay refund id"), { target: { value: "rfnd_1" } });
    await click("Mark refunded");
    expect(findClaims(document.body.textContent ?? "")).toEqual([]);
  });
});
