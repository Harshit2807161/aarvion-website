import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addressView } from "../../../tests/helpers/address";
import { LiveRegion } from "@/components/feedback/live-region";
import { AddressForm } from "./address-form";
import { addAddress } from "./checkout-api";

vi.mock("./checkout-api", () => ({ addAddress: vi.fn() }));
const add = vi.mocked(addAddress);

const BOOK = [addressView()];
const OK = { ok: true as const, address: BOOK[0]!, addresses: BOOK };

function setup(props: Partial<React.ComponentProps<typeof AddressForm>> = {}) {
  const onSaved = vi.fn();
  render(
    <>
      <AddressForm onSaved={onSaved} onCancel={vi.fn()} onLimit={vi.fn()} {...props} />
      <LiveRegion />
    </>,
  );
  return { onSaved };
}
const live = () => document.getElementById("live")!.textContent;

beforeEach(() => {
  vi.resetAllMocks();
});

describe("AddressForm: reused to edit (R8)", () => {
  it("fills every field from `initial`, with the default box set from its flag", () => {
    setup({
      initial: addressView({ landmark: "Near the metro", isDefault: true }),
      submitLabel: "Save address",
    });
    expect(screen.getByLabelText("Full name")).toHaveValue("Priya Sharma");
    expect(screen.getByLabelText("Mobile number")).toHaveValue("9876543210");
    expect(screen.getByLabelText("Flat, house no., building")).toHaveValue(
      "Flat 302, Sunrise Apartments",
    );
    expect(screen.getByLabelText("Area, street, sector")).toHaveValue("Sector 9, Dwarka");
    expect(screen.getByLabelText("Landmark (optional)")).toHaveValue("Near the metro");
    expect(screen.getByLabelText("Pincode")).toHaveValue("110075");
    expect(screen.getByLabelText("City or town")).toHaveValue("New Delhi");
    expect(screen.getByLabelText("State or union territory")).toHaveValue("Delhi");
    expect(screen.getByLabelText("Make this my default address")).toBeChecked();
  });

  it("is empty and unchecked without `initial`, and says the checkout's own label", () => {
    setup();
    expect(screen.getByLabelText("Full name")).toHaveValue("");
    expect(screen.getByLabelText("Make this my default address")).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Save and deliver here" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "New address" })).not.toHaveFocus();
  });

  it("takes its title and button label from the props, and focuses the title when asked", () => {
    setup({ title: "Edit address", submitLabel: "Save address", focusTitle: true });
    const h = screen.getByRole("heading", { name: "Edit address" });
    expect(h).toHaveAttribute("tabindex", "-1");
    expect(h).toHaveFocus();
    expect(screen.getByRole("button", { name: "Save address" })).toBeInTheDocument();
  });

  it("sends the checked input through `submit` instead of the checkout call, and stays silent", async () => {
    const submit = vi.fn().mockResolvedValue(OK);
    const { onSaved } = setup({
      initial: addressView({ isDefault: false }),
      submit,
      announceSaved: false,
    });
    await userEvent.clear(screen.getByLabelText("City or town"));
    await userEvent.type(screen.getByLabelText("City or town"), "Gurugram");
    await userEvent.click(screen.getByRole("button", { name: "Save and deliver here" }));
    expect(submit).toHaveBeenCalledWith({
      name: "Priya Sharma",
      mobile: "9876543210",
      line1: "Flat 302, Sunrise Apartments",
      line2: "Sector 9, Dwarka",
      pincode: "110075",
      city: "Gurugram",
      state: "Delhi",
      makeDefault: false,
    });
    expect(add).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledWith({ address: OK.address, addresses: OK.addresses });
    expect(live()).toBe("");
  });

  it("still announces 'Address saved.' by default (the checkout)", async () => {
    add.mockResolvedValue(OK);
    setup({ initial: addressView() });
    await userEvent.click(screen.getByRole("button", { name: "Save and deliver here" }));
    await vi.waitFor(() => expect(live()).toContain("Address saved."));
  });

  it("lets the page take a refusal: no note, no announcement", async () => {
    const submit = vi.fn().mockResolvedValue({ ok: false, error: "not_found" });
    const onRefused = vi.fn().mockReturnValue(true);
    setup({ initial: addressView(), submit, onRefused });
    await userEvent.click(screen.getByRole("button", { name: "Save and deliver here" }));
    expect(onRefused).toHaveBeenCalledWith("not_found");
    expect(document.querySelector(".note--bad")).toBeNull();
    expect(live()).toBe("");
  });

  it("shows and announces a refusal the page does not take", async () => {
    const submit = vi.fn().mockResolvedValue({ ok: false, error: "network" });
    const onRefused = vi.fn().mockReturnValue(false);
    setup({ initial: addressView(), submit, onRefused });
    await userEvent.click(screen.getByRole("button", { name: "Save and deliver here" }));
    const msg = "We couldn’t save that address. Check your connection and try again.";
    expect(await screen.findByText(msg)).toBeInTheDocument();
    await vi.waitFor(() => expect(live()).toContain(msg));
  });
});
