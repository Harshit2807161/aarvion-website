import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import { istInputToIso, ReturnForm } from "./return-form";

// Delivered 29 Nov 2026, 10:00 am IST: the 48 hours end 1 Dec 2026, 10:00 am IST (04:30Z).
const DELIVERED = "2026-11-29T04:30:00.000Z";

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
function mockApi(status = 200, body: unknown = { order: {}, refund: null }) {
  const fn = vi.fn(async () => json(status, body));
  vi.stubGlobal("fetch", fn);
  return fn;
}
const sent = (fn: ReturnType<typeof mockApi>) =>
  fn.mock.calls.map((c) => {
    const [url, init] = c as unknown as [string, RequestInit];
    return { url, body: JSON.parse(String(init.body)) as unknown };
  });

const onDone = vi.fn();
function mount() {
  render(<ReturnForm number="AAR-2026-00041" rev={7} deliveredAt={DELIVERED} onDone={onDone} />);
}
async function submit() {
  fireEvent.click(screen.getByRole("button", { name: "Open return" }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}
function fill(reason: string, when: string, note = "") {
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: reason } });
  fireEvent.change(screen.getByLabelText("When did the customer report it?"), {
    target: { value: when },
  });
  if (note) fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: note } });
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-01T06:00:00Z") }); // 11:30 am IST, after the deadline
  onDone.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("istInputToIso", () => {
  it("reads a datetime-local value as IST", () => {
    expect(istInputToIso("2026-11-30T10:00")).toBe("2026-11-30T04:30:00.000Z");
    expect(istInputToIso("2026-11-30")).toBeNull();
    expect(istInputToIso("2026-02-30T10:00")).toBeNull();
  });
});

describe("the return form", () => {
  it("shows the 48-hour deadline computed from the delivery", () => {
    mockApi();
    mount();
    expect(screen.getByText(/1 Dec 2026, 10:00 am/)).toBeInTheDocument();
    expect(screen.getByLabelText("When did the customer report it?")).toHaveAttribute(
      "min",
      "2026-11-29T10:00",
    );
  });

  it("refuses a report after the deadline in the browser and sends nothing", async () => {
    const fn = mockApi();
    mount();
    fill("damaged", "2026-12-01T10:01");
    await submit();
    expect(fn).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("more than 48 hours after delivery");
  });

  it("refuses a missing reason and a report before the delivery", async () => {
    const fn = mockApi();
    mount();
    fill("", "2026-11-30T10:00");
    await submit();
    expect(screen.getByRole("alert")).toHaveTextContent("Choose a reason.");
    fill("damaged", "2026-11-29T09:59");
    await submit();
    expect(screen.getByRole("alert")).toHaveTextContent("before the delivery");
    expect(fn).not.toHaveBeenCalled();
  });

  it("sends the IST time as an ISO instant, once, with the order's rev", async () => {
    const fn = mockApi();
    mount();
    fill("wrong_item", "2026-11-30T10:00", "Box had another strength");
    fireEvent.click(screen.getByRole("button", { name: "Open return" }));
    await submit(); // a second click while the first is in flight
    expect(sent(fn)).toEqual([
      {
        url: "/api/admin/orders/AAR-2026-00041/return",
        body: {
          action: "open",
          reason: "wrong_item",
          reportedAt: "2026-11-30T04:30:00.000Z",
          note: "Box had another strength",
          expectedRev: 7,
        },
      },
    ]);
    expect(screen.getByRole("status")).toHaveTextContent("Return opened.");
    expect(onDone).toHaveBeenCalledWith({ kind: "ok", text: "Return opened." }, true);
  });

  it("shows the server's own reason for a refusal", async () => {
    mockApi(409, { error: "return_exists" });
    mount();
    fill("expired", "2026-11-30T10:00");
    await submit();
    expect(screen.getByRole("alert")).toHaveTextContent("This order already has a return.");
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ kind: "error" }), true); // a 409 reloads
  });

  it("sends nothing while the order is being read again", async () => {
    const fn = mockApi();
    render(
      <ReturnForm
        number="AAR-2026-00041"
        rev={7}
        deliveredAt={DELIVERED}
        disabled
        onDone={onDone}
      />,
    );
    fill("damaged", "2026-11-30T10:00");
    expect(screen.getByRole("button", { name: "Open return" })).toBeDisabled();
    fireEvent.submit(screen.getByRole("button", { name: "Open return" }).closest("form")!);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fn).not.toHaveBeenCalled();
  });

  it("starts the time picker at the first whole minute after the delivery", () => {
    mockApi();
    render(
      <ReturnForm
        number="AAR-2026-00041"
        rev={7}
        deliveredAt="2026-11-29T04:30:30.000Z"
        onDone={onDone}
      />,
    );
    expect(screen.getByLabelText("When did the customer report it?")).toHaveAttribute(
      "min",
      "2026-11-29T10:01",
    );
  });

  it("says nothing it may not claim", () => {
    mockApi();
    mount();
    expect(findClaims(document.body.textContent ?? "")).toEqual([]);
  });
});
