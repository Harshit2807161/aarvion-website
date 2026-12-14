import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addressView } from "../../../tests/helpers/address";
import { findClaims } from "../../../tests/helpers/claims";
import { AddressStep, addressSummary } from "./address-step";
import { addAddress } from "./checkout-api";

vi.mock("./checkout-api", () => ({ addAddress: vi.fn() }));
const add = vi.mocked(addAddress);

const SAVED = [
  addressView({ id: "a1", isDefault: true }),
  addressView({
    id: "a2",
    name: "Rakesh Sharma",
    mobile: "9123456780",
    line1: "House 14, Gandhi Nagar",
    line2: "Civil Lines",
    landmark: "Opposite the post office",
    pincode: "302006",
    city: "Jaipur",
    state: "Rajasthan",
    isDefault: false,
  }),
];
function setup(addresses = SAVED, chosenId: string | null = null) {
  const onChosen = vi.fn();
  const onAdded = vi.fn();
  const view = render(
    <AddressStep
      addresses={addresses}
      chosenId={chosenId}
      onChosen={onChosen}
      onAdded={onAdded}
      onLimit={vi.fn()}
    />,
  );
  return { onChosen, onAdded, ...view };
}
const text = () => document.body.textContent!.replace(/\s+/g, " ");

beforeEach(() => {
  vi.resetAllMocks();
});

describe("no saved address", () => {
  it("opens the form, with no list and no Deliver button", () => {
    setup([]);
    expect(document.querySelector("form#co-form")).not.toBeNull();
    expect(document.querySelector("fieldset.opts")).toBeNull();
    expect(screen.queryByRole("button", { name: "Deliver to this address" })).toBeNull();
    const toggle = document.querySelector<HTMLButtonElement>("button.opt-add")!;
    expect(toggle.hidden).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it("saving the form reports the saved address and the new list, then chooses the new address", async () => {
    const created = addressView({ id: "new1", name: "Asha Verma", isDefault: false });
    add.mockResolvedValue({ ok: true, address: created, addresses: [created] });
    const { onAdded, onChosen } = setup([]);
    for (const [label, value] of [
      ["Full name", "Asha Verma"],
      ["Mobile number", "9876543210"],
      ["Flat, house no., building", "B-12, Green Park"],
      ["Area, street, sector", "Near the market"],
      ["Pincode", "110016"],
      ["City or town", "New Delhi"],
    ] as const) {
      await userEvent.type(screen.getByLabelText(label), value);
    }
    await userEvent.selectOptions(screen.getByLabelText("State or union territory"), "Delhi");
    await userEvent.click(screen.getByRole("button", { name: "Save and deliver here" }));
    await waitFor(() => expect(onChosen).toHaveBeenCalledWith("new1"));
    expect(onAdded).toHaveBeenCalledWith({ address: created, addresses: [created] });
  });
});

describe("saved addresses", () => {
  it("lists them, the default checked, and Deliver to this address chooses it", async () => {
    const { onChosen } = setup();
    const group = screen.getByRole("group", { name: "Saved addresses" });
    expect(group.className).toBe("opts opts--2");
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => (r as HTMLInputElement).checked)).toEqual([true, false]);
    expect(within(group).getByText("Default")).toBeInTheDocument();
    expect(group.textContent).toContain("Jaipur, Rajasthan 302006");
    expect(group.textContent).toContain("+91 91234 56780");
    expect(document.querySelector("form#co-form")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Deliver to this address" }));
    expect(onChosen).toHaveBeenCalledExactlyOnceWith("a1");
  });

  it("delivers to the one picked, and preselects the one already chosen", async () => {
    const first = setup(SAVED, "a2");
    expect(screen.getByRole("radio", { name: /Rakesh Sharma/ })).toBeChecked();
    await userEvent.click(screen.getByRole("radio", { name: /Priya Sharma/ }));
    await userEvent.click(screen.getByRole("button", { name: "Deliver to this address" }));
    expect(first.onChosen).toHaveBeenCalledWith("a1");
  });

  it("Add a new address opens the form (aria-expanded), focuses the name, hides Deliver; Cancel undoes it and refocuses", async () => {
    setup();
    const toggle = screen.getByRole("button", { name: "Add a new address" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBe("co-form");
    await userEvent.click(toggle);
    expect(document.querySelector("form#co-form")).not.toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText("Full name"));
    expect(toggle.hidden).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByRole("button", { name: "Deliver to this address" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.querySelector("form#co-form")).toBeNull();
    expect(document.activeElement).toBe(toggle);
    expect(screen.getByRole("button", { name: "Deliver to this address" })).toBeInTheDocument();
  });

  it("summarises an address as name, first line, city and pincode", () => {
    expect(addressSummary(SAVED[0]!)).toBe(
      "Priya Sharma, Flat 302, Sunrise Apartments, New Delhi 110075",
    );
  });

  it("makes no claims and adds no live region of its own", () => {
    const { container } = setup();
    expect(findClaims(text())).toEqual([]);
    expect(container.querySelectorAll("[aria-live], [role=status], [role=alert]")).toHaveLength(0);
  });
});
