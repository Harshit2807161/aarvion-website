import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { StaffOrderRow } from "@/server/admin/orders";
import { PayChip, payWords } from "./order-parts";

const FLAGS: StaffOrderRow["flags"] = {
  checkBlocked: false,
  refundBlocked: null,
  codToCollect: false,
  codCollected: false,
  returnOpen: false,
};

type Pay = Pick<StaffOrderRow, "method" | "paymentStatus" | "flags">;
const cod = (flags: Partial<StaffOrderRow["flags"]> = {}): Pay => ({
  method: "cod",
  paymentStatus: "pending",
  flags: { ...FLAGS, ...flags },
});

describe("the payment words staff read", () => {
  it("says a delivered COD order whose cash is recorded is collected, not unpaid", () => {
    expect(payWords(cod({ codCollected: true }))).toBe("COD · Cash collected");
  });

  it("keeps To collect for a delivered COD order whose cash is not recorded", () => {
    expect(payWords(cod({ codToCollect: true }))).toBe("COD · To collect");
  });

  it("keeps Unpaid for a COD order that has not been delivered", () => {
    expect(payWords(cod())).toBe("COD · Unpaid");
  });

  it("keeps the online words", () => {
    expect(payWords({ method: "prepaid", paymentStatus: "paid", flags: FLAGS })).toBe(
      "Online · Paid",
    );
  });

  it("draws the collected chip in the ok tone", () => {
    render(<PayChip order={cod({ codCollected: true })} />);
    expect(screen.getByText("COD · Cash collected")).toHaveClass("chip", "ok");
  });
});
