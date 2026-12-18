import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import { MismatchResolve } from "./mismatch-resolve";
import { SaidLine, useAct, type Act } from "./queue-actions";

/** "I refunded it in Razorpay" and, for an admin, "No refund needed" (D19). */
const MISMATCH = { orderId: "a".repeat(24), paymentId: "pay_Mism4tch01" };

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
function mockApi(status = 200, body: unknown = { ok: true }) {
  const fn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
    json(status, body),
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}
const posts = (fn: ReturnType<typeof mockApi>) =>
  fn.mock.calls.map((c) => ({ url: c[0], body: JSON.parse(String(c[1]!.body)) as unknown }));

const reload = vi.fn();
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

describe("mismatches", () => {
  it("offers No refund needed to an admin only", () => {
    mockApi();
    const { unmount } = render(
      <Group>{(a) => <MismatchResolve row={MISMATCH} isAdmin={false} act={a} />}</Group>,
    );
    expect(screen.getByRole("button", { name: "I refunded it in Razorpay" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "No refund needed" })).toBeNull();
    unmount();
    render(<Group>{(a) => <MismatchResolve row={MISMATCH} isAdmin act={a} />}</Group>);
    expect(screen.getByRole("button", { name: "No refund needed" })).toBeInTheDocument();
  });

  it("I refunded it in Razorpay sends the order and payment ids", async () => {
    const fn = mockApi(200, { ok: true });
    render(<Group>{(a) => <MismatchResolve row={MISMATCH} isAdmin={false} act={a} />}</Group>);
    await confirm("I refunded it in Razorpay");
    expect(posts(fn)).toEqual([
      {
        url: "/api/admin/queues/mismatches/resolve",
        body: { ...MISMATCH, resolution: "refunded_in_dashboard" },
      },
    ]);
    expect(screen.getByRole("status")).toHaveTextContent("Mismatch closed.");
  });

  it("an admin closes one with no refund only after choosing why", async () => {
    const fn = mockApi(200, { ok: true });
    render(<Group>{(a) => <MismatchResolve row={MISMATCH} isAdmin act={a} />}</Group>);
    await click("No refund needed");
    await click("Confirm");
    expect(fn).not.toHaveBeenCalled();
    expect(screen.getByRole("group")).toHaveTextContent("Choose why no refund is needed.");
    fireEvent.change(screen.getByLabelText("Why is no refund needed?"), {
      target: { value: "test_payment" },
    });
    await click("Confirm");
    expect(posts(fn)).toEqual([
      {
        url: "/api/admin/queues/mismatches/resolve",
        body: { ...MISMATCH, resolution: "no_refund_needed", why: "test_payment" },
      },
    ]);
  });
});

describe("mismatch refusals, each in its own words", () => {
  it.each([
    [409, "not_refunded_at_gateway", "Razorpay does not show this payment as refunded yet."],
    [409, "already_resolved", "This mismatch was already closed."],
  ] as const)("%i %s", async (status, error, text) => {
    const fn = mockApi(status, { error });
    render(<Group>{(a) => <MismatchResolve row={MISMATCH} isAdmin={false} act={a} />}</Group>);
    await confirm("I refunded it in Razorpay");
    expect(fn).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent(text);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("says nothing it may not claim", async () => {
    mockApi();
    render(<Group>{(a) => <MismatchResolve row={MISMATCH} isAdmin act={a} />}</Group>);
    await click("No refund needed");
    expect(findClaims(document.body.textContent ?? "")).toEqual([]);
  });
});
