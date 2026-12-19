import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { prepaidTotals } from "@/server/catalogue/cart-totals";
import type { CheckoutView } from "@/server/orders/checkout";
import { findClaims } from "../../../tests/helpers/claims";
import { PaymentStep } from "./payment-step";

const pay = (onlineEnabled: boolean, payablePaise: number): CheckoutView["payment"] => {
  const allowed = payablePaise <= 500_000;
  return {
    onlineEnabled,
    codLimitPaise: 500_000,
    cod: { allowed, reason: allowed ? null : "over_limit" },
    prepaidTotals: onlineEnabled
      ? prepaidTotals({
          packs: 1,
          mrpPaise: payablePaise,
          discountPaise: 0,
          deliveryPaise: 0,
          payablePaise,
        })
      : null,
  };
};
const step = (
  onlineEnabled: boolean,
  payablePaise: number,
  chosen: "cod" | "prepaid" | null = null,
) => {
  const onChosen = vi.fn();
  const r = render(
    <PaymentStep
      payment={pay(onlineEnabled, payablePaise)}
      payablePaise={payablePaise}
      chosen={chosen}
      onChosen={onChosen}
    />,
  );
  return { onChosen, text: () => r.container.textContent!.replace(/\s+/g, " ") };
};
const radio = (name: string) => screen.getByRole("radio", { name: new RegExp(name) });
const cont = () => screen.queryByRole("button", { name: "Continue to review" });

describe("PaymentStep with online payments off", () => {
  it("offers cash on delivery only, and names no UPI, card or refund", async () => {
    const { onChosen, text } = step(false, 477_400);
    expect(screen.getAllByRole("radio")).toHaveLength(1);
    expect((radio("Cash on delivery") as HTMLInputElement).checked).toBe(true);
    expect(text()).toContain(
      "Pay in cash when the order reaches you. Available for orders up to ₹5,000.",
    );
    expect(text()).not.toMatch(/UPI|card|refund|online|Razorpay|% off|discount/i);
    await userEvent.click(cont()!);
    expect(onChosen).toHaveBeenCalledWith("cod");
  });

  it("over the limit says the order cannot be placed, and offers no Continue", () => {
    const { text } = step(false, 600_000);
    expect(text()).toContain(
      "Cash on delivery is available for orders up to ₹5,000. This order is ₹6,000; remove some packs to place it.",
    );
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    expect(cont()).toBeNull();
    expect(text()).not.toMatch(/UPI|card|refund|online|Razorpay/i);
  });
});

describe("PaymentStep with online payments on", () => {
  it("shows what each method costs before either is chosen", () => {
    step(true, 477_400);
    expect(radio("Pay online").closest("label")).toHaveTextContent("10% off, you pay ₹4,296");
    expect(radio("Cash on delivery").closest("label")).toHaveTextContent("You pay ₹4,774");
  });

  it("offers online (preselected, with its refund line) and cash on delivery", async () => {
    const { onChosen, text } = step(true, 477_400);
    expect((radio("Pay online") as HTMLInputElement).checked).toBe(true);
    expect(text()).toContain("UPI, debit or credit card, or netbanking, through Razorpay.");
    expect(text()).toContain(
      "If the pharmacist can’t approve your prescription, the full amount goes back to the account you paid from.",
    );
    await userEvent.click(radio("Cash on delivery"));
    await userEvent.click(cont()!);
    expect(onChosen).toHaveBeenCalledWith("cod");
  });

  it("over the limit disables cash on delivery with the prototype's reason, tied to it", async () => {
    const { onChosen } = step(true, 600_000);
    const cod = radio("Cash on delivery") as HTMLInputElement;
    expect(cod.disabled).toBe(true);
    const why = document.getElementById(cod.getAttribute("aria-describedby")!)!;
    expect(why.textContent).toBe(
      "Not available for this order: its total is ₹6,000, above the ₹5,000 limit. Pay online, or remove some packs.",
    );
    expect(why.querySelector("b.mono")?.textContent).toBe("₹6,000");
    await userEvent.click(cont()!);
    expect(onChosen).toHaveBeenCalledWith("prepaid");
  });

  it("keeps a method already chosen when coming back, unless it is no longer allowed", () => {
    step(true, 477_400, "cod");
    expect((radio("Cash on delivery") as HTMLInputElement).checked).toBe(true);
  });

  it("makes no claims and adds no live region", () => {
    const { text } = step(true, 600_000);
    expect(findClaims(text())).toEqual([]);
    expect(document.querySelector("output, [aria-live], [role=status], [role=alert]")).toBeNull();
  });
});
