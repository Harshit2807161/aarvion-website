import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CheckoutRoute, { metadata } from "@/app/(checkout)/checkout/page";
import { ROUTES } from "@/config/routes";
import type { CheckoutView } from "@/server/orders/checkout";
import { cartTotals } from "@/server/catalogue/cart-totals";
import { findClaims } from "../../../tests/helpers/claims";
import { pricedLine } from "../../../tests/helpers/cart";
import { addressView } from "../../../tests/helpers/address";
import { rxListItem } from "../../../tests/helpers/rx-list-item";
import type { RxUploadFormProps } from "@/components/rx/rx-upload-form";
import { fetchSessionState } from "@/components/auth/session-state";
import { addAddress, getCheckout } from "./checkout-api";

vi.mock("./checkout-api", () => ({ getCheckout: vi.fn(), addAddress: vi.fn() }));
const get = vi.mocked(getCheckout);
vi.mock("@/components/auth/session-state", () => ({ fetchSessionState: vi.fn() }));
const session = vi.mocked(fetchSessionState);

// R6's form has its own tests; here a stand-in that reports one upload.
const UPLOADED = rxListItem({ id: "ffffffffffffffffffffffff", patientName: "Meera Iyer" });
function StubForm({ onUploaded }: RxUploadFormProps) {
  return (
    <button type="button" onClick={() => onUploaded(UPLOADED)}>
      stub send
    </button>
  );
}
vi.mock("@/components/rx/load-rx-upload-form", () => ({
  loadRxUploadForm: () => Promise.resolve(StubForm),
}));
const add = vi.mocked(addAddress);

const LINES = [pricedLine(2), pricedLine(1, { slug: "win2age", name: "Win2Age", mrpPaise: 30000 })];
const viewOf = (over: Partial<CheckoutView> = {}): CheckoutView => ({
  cart: { lines: LINES, totals: cartTotals(LINES), removed: [] },
  cartRev: 3,
  addresses: [],
  rx: { needed: true, saved: [], past: [] },
  payment: {
    onlineEnabled: false,
    codLimitPaise: 500_000,
    cod: { allowed: true, reason: null },
    prepaidTotals: null,
  },
  keyId: null,
  ...over,
});
const loaded = (v: CheckoutView = viewOf()) => get.mockResolvedValue({ ok: true, view: v });
const page = () => render(<CheckoutRoute />);
const text = () => document.body.textContent!.replace(/\s+/g, " ");

beforeEach(() => {
  vi.resetAllMocks();
  session.mockResolvedValue({ state: "in", name: "Asha", id: "aaa" });
});

describe("/checkout page shell", () => {
  it("is noindex and titled Checkout", () => {
    expect(metadata).toEqual({ title: "Checkout", robots: { index: false } });
  });

  it("has the band: Back to cart, the h1 and the four-step rail, before any data arrives", () => {
    get.mockReturnValue(new Promise(() => {}));
    page();
    const back = screen.getByRole("link", { name: "Back to cart" });
    expect(back.getAttribute("href")).toBe(ROUTES.cart);
    expect(screen.getByRole("heading", { level: 1, name: "Checkout" })).toBeInTheDocument();
    const labels = [...document.querySelectorAll("ol.prog .prog-label")].map((e) => e.textContent);
    expect(labels).toEqual(["Address", "Prescription", "Payment", "Review"]);
    expect(document.querySelector("ol.prog")?.getAttribute("aria-label")).toBe("Checkout steps");
    expect(document.querySelector(".prog-item.is-current")?.getAttribute("data-prog")).toBe("1");
    expect(screen.getByText("Loading your checkout…")).toBeInTheDocument();
  });

  it("locks every rail button until the steps can be used: no tab stop that does nothing", () => {
    get.mockReturnValue(new Promise(() => {}));
    page();
    const buttons = [...document.querySelectorAll<HTMLButtonElement>(".prog [data-goto]")];
    expect(buttons.map((b) => b.disabled)).toEqual([true, true, true, true]);
  });
});

describe("CheckoutPage", () => {
  it("signed out: Sign in is a real link to /login that returns to /checkout", async () => {
    get.mockResolvedValue({ ok: false, error: "unauthenticated" });
    page();
    const link = await screen.findByRole("link", { name: "Sign in" });
    expect(link.getAttribute("href")).toBe("/login?next=%2Fcheckout");
    expect(document.querySelector(".co-grid")).toBeNull();
  });

  it("a guest gets the panel from the session alone: no 401 from the checkout API (V1 6)", async () => {
    session.mockResolvedValue({ state: "out" });
    page();
    expect(await screen.findByRole("link", { name: "Sign in" })).toBeInTheDocument();
    expect(get).not.toHaveBeenCalled();
    // A person glyph in the well, not the letters "In".
    const well = document.querySelector(".well--empty")!;
    expect(well.textContent).toBe("");
    expect(well.querySelector("svg")).not.toBeNull();
  });

  it("a session that could not be read still tries the checkout", async () => {
    session.mockResolvedValue({ state: "unknown" });
    loaded();
    page();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  });

  it("an empty cart: the empty state with a link to the cart", async () => {
    loaded(viewOf({ cart: { lines: [], totals: cartTotals([]), removed: [] } }));
    page();
    expect(await screen.findByRole("heading", { name: "Your cart is empty" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to your cart" }).getAttribute("href")).toBe(
      ROUTES.cart,
    );
    expect(document.querySelector(".co-grid")).toBeNull();
  });

  it("a failed load says so and retries", async () => {
    get.mockResolvedValueOnce({ ok: false, error: "network" });
    page();
    expect(await screen.findByText(/couldn’t load your checkout/)).toBeInTheDocument();
    loaded();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Total payable")).toBeInTheDocument();
  });

  it("with a view: the four steps beside the order summary", async () => {
    loaded();
    page();
    await screen.findByText("Total payable");
    const heads = [...document.querySelectorAll(".co-steps h2")].map((h) => h.textContent);
    expect(heads).toEqual([
      "Delivery address",
      "Prescription",
      "Payment",
      "Review and place order",
    ]);
    expect(document.querySelectorAll(".co-steps h2[tabindex='-1']")).toHaveLength(4);
    expect(document.querySelector(".cstep.is-current")?.getAttribute("data-cstep")).toBe("1");
    expect(document.querySelectorAll(".co-steps section[aria-labelledby]")).toHaveLength(0);
    expect(document.querySelector(".co-grid .co-aside details.co-sum")).not.toBeNull();
  });

  it("says nothing of online payment, UPI or cards while online payments are off", async () => {
    loaded();
    page();
    await screen.findByText("Total payable");
    expect(text()).not.toMatch(/online|UPI|card|netbanking/i);
  });

  it("makes no claims", async () => {
    loaded();
    page();
    await screen.findByText("Total payable");
    expect(findClaims(text())).toEqual([]);
  });

  it("adds no live region of its own", async () => {
    loaded();
    const { container } = page();
    await screen.findByText("Total payable");
    expect(container.querySelector("[aria-live], [role=status], [role=alert]")).toBeNull();
  });
});

describe("the address step in the page", () => {
  const PRIYA = addressView({ id: "a1" });
  const deliver = () =>
    userEvent.click(screen.getByRole("button", { name: "Deliver to this address" }));

  it("step 1 shows the saved addresses with the default checked; the other steps have no body yet", async () => {
    loaded(
      viewOf({
        addresses: [PRIYA, addressView({ id: "a2", name: "Rakesh Sharma", isDefault: false })],
      }),
    );
    page();
    await screen.findByText("Total payable");
    expect(screen.getAllByRole("radio").map((r) => (r as HTMLInputElement).checked)).toEqual([
      true,
      false,
    ]);
    expect(document.querySelectorAll(".cstep:not(.is-current) .cstep-body")).toHaveLength(0);
  });

  it("with no saved address the form is open on step 1", async () => {
    loaded();
    page();
    await screen.findByText("Total payable");
    expect(document.querySelector('.cstep[data-cstep="1"] form#co-form')).not.toBeNull();
  });

  it("Deliver to this address completes step 1: it is summarised, can be changed, and step 2 takes focus", async () => {
    loaded(viewOf({ addresses: [PRIYA] }));
    page();
    await screen.findByText("Total payable");
    await deliver();
    await waitFor(() => expect(document.activeElement?.id).toBe("s2-h"));
    const one = document.querySelector('.cstep[data-cstep="1"]')!;
    expect(one.className).toContain("is-done");
    expect(one.querySelector(".cstep-summary")?.textContent).toBe(
      "Priya Sharma, Flat 302, Sunrise Apartments, New Delhi 110075",
    );
    expect(one.querySelector(".cstep-body")).toBeNull();
    await userEvent.click(
      within(one as HTMLElement).getByRole("button", { name: "Change delivery address" }),
    );
    await waitFor(() => expect(document.activeElement?.id).toBe("s1-h"));
    expect(screen.getByRole("radio", { name: /Priya Sharma/ })).toBeChecked();
    expect(one.querySelector(".cstep-summary")).toBeNull();
  });

  it("a saved address joins the list the step keeps and is the one delivered to", async () => {
    const created = addressView({
      id: "n1",
      name: "Asha Verma",
      isDefault: false,
      line1: "B-12, Green Park",
    });
    loaded();
    add.mockResolvedValue({ ok: true, address: created, addresses: [created] });
    page();
    await screen.findByText("Total payable");
    for (const [label, value] of [
      ["Full name", "Asha Verma"],
      ["Mobile number", "9876543210"],
      ["Flat, house no., building", "B-12, Green Park"],
      ["Area, street, sector", "Near the market"],
      ["Pincode", "110075"],
      ["City or town", "New Delhi"],
    ]) {
      await userEvent.type(screen.getByLabelText(label!), value!);
    }
    await userEvent.selectOptions(screen.getByLabelText("State or union territory"), "Delhi");
    await userEvent.click(screen.getByRole("button", { name: "Save and deliver here" }));
    await waitFor(() => expect(document.activeElement?.id).toBe("s2-h"));
    expect(document.querySelector('.cstep[data-cstep="1"] .cstep-summary')?.textContent).toBe(
      "Asha Verma, B-12, Green Park, New Delhi 110075",
    );
    await userEvent.click(screen.getByRole("button", { name: "Change delivery address" }));
    expect(await screen.findByRole("radio", { name: /Asha Verma/ })).toBeChecked();
  });

  it("a signed-in cart that needs no prescription goes from address to payment", async () => {
    loaded(viewOf({ addresses: [PRIYA], rx: { needed: false, saved: [], past: [] } }));
    page();
    await screen.findByText("Total payable");
    await deliver();
    await waitFor(() => expect(document.activeElement?.id).toBe("s3-h"));
    expect(document.querySelector('.cstep[data-cstep="2"] .cstep-summary')?.textContent).toBe(
      "No prescription needed",
    );
  });

  it("a full address book re-reads the checkout without a loading state, so the missing card appears and the typed form stays", async () => {
    const nine = Array.from({ length: 9 }, (_, i) =>
      addressView({ id: `x${i}`, isDefault: i === 0 }),
    );
    loaded(viewOf({ addresses: nine }));
    add.mockResolvedValue({ ok: false, error: "address_limit" });
    page();
    await screen.findByText("Total payable");
    expect(screen.getAllByRole("radio")).toHaveLength(9);
    await userEvent.click(screen.getByRole("button", { name: "Add a new address" }));
    for (const [label, value] of [
      ["Full name", "Asha Verma"],
      ["Mobile number", "9876543210"],
      ["Flat, house no., building", "B-12, Green Park"],
      ["Area, street, sector", "Near the market"],
      ["Pincode", "110075"],
      ["City or town", "New Delhi"],
    ]) {
      await userEvent.type(screen.getByLabelText(label!), value!);
    }
    await userEvent.selectOptions(screen.getByLabelText("State or union territory"), "Delhi");
    // The tenth card, saved elsewhere, arrives with the re-read.
    const ten = [...nine, addressView({ id: "x9", name: "Saved Elsewhere", isDefault: false })];
    loaded(viewOf({ addresses: ten }));
    await userEvent.click(screen.getByRole("button", { name: "Save and deliver here" }));
    await waitFor(() => expect(screen.getAllByRole("radio")).toHaveLength(10));
    expect(get).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Loading your checkout…")).toBeNull();
    expect(screen.getByLabelText("Full name")).toHaveValue("Asha Verma");
    expect(screen.getByText(/You have 10 saved addresses/)).toBeInTheDocument();
  });

  it("a failed re-read leaves the page as it was", async () => {
    loaded(viewOf({ addresses: [PRIYA] }));
    add.mockResolvedValue({ ok: false, error: "address_limit" });
    page();
    await screen.findByText("Total payable");
    await userEvent.click(screen.getByRole("button", { name: "Add a new address" }));
    for (const [label, value] of [
      ["Full name", "Asha Verma"],
      ["Mobile number", "9876543210"],
      ["Flat, house no., building", "B-12, Green Park"],
      ["Area, street, sector", "Near the market"],
      ["Pincode", "110075"],
      ["City or town", "New Delhi"],
    ]) {
      await userEvent.type(screen.getByLabelText(label!), value!);
    }
    await userEvent.selectOptions(screen.getByLabelText("State or union territory"), "Delhi");
    get.mockResolvedValue({ ok: false, error: "network" });
    await userEvent.click(screen.getByRole("button", { name: "Save and deliver here" }));
    await screen.findByText(/You have 10 saved addresses/);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("radio")).toBeInTheDocument();
    expect(screen.queryByText(/couldn’t load your checkout/)).toBeNull();
  });
});

describe("the prescription step in the page", () => {
  const PRIYA = addressView({ id: "a1" });
  const APPROVED = {
    ...rxListItem({
      id: "000000000000000000000001",
      patientName: "Priya Sharma",
      uploadedAt: "2026-11-12T08:00:00.000Z",
      status: "approved",
      validUntilDay: "2027-05-10",
    }),
    usable: true,
  };
  const PENDING = {
    ...rxListItem({ id: "000000000000000000000002", patientName: "Rakesh Sharma" }),
    usable: true,
  };
  const PAST = {
    orderNumber: "AAR-2610-00017",
    orderedAt: "2026-10-22T08:00:00.000Z",
    itemsLabel: "Sacuwin 100",
    rx: { ...APPROVED, id: "000000000000000000000009", patientName: "Rakesh Sharma" },
  };
  // Only Sacuwin 100 needs a prescription; Win2Age does not.
  const MIXED = [
    pricedLine(2),
    pricedLine(1, { slug: "win2age", name: "Win2Age", rxRequired: false }),
  ];
  const withRx = (saved = [APPROVED, PENDING], past: (typeof PAST)[] = []) =>
    viewOf({
      addresses: [PRIYA],
      cart: { lines: MIXED, totals: cartTotals(MIXED), removed: [] },
      rx: { needed: true, saved, past },
    });
  const toStep2 = async (v = withRx()) => {
    loaded(v);
    page();
    await screen.findByText("Total payable");
    await userEvent.click(screen.getByRole("button", { name: "Deliver to this address" }));
    await waitFor(() => expect(document.activeElement?.id).toBe("s2-h"));
  };
  const step = (n: number) => document.querySelector<HTMLElement>(`.cstep[data-cstep="${n}"]`)!;
  const use = () => userEvent.click(screen.getByRole("button", { name: "Use this prescription" }));

  it("step 2 names only the medicines that need a prescription and lists the saved ones", async () => {
    await toStep2();
    expect(step(2).querySelector(".cstep-lede")?.textContent).toBe(
      "Your order has 1 prescription medicine: Sacuwin 100. A pharmacist checks that the prescription covers each one before we pack.",
    );
    expect(
      within(step(2))
        .getAllByRole("radio")
        .filter((r) => (r as HTMLInputElement).name === "rx"),
    ).toHaveLength(2);
    expect(step(3).querySelector(".cstep-body")).toBeNull();
    expect(step(1).querySelector(".cstep-body")).toBeNull();
  });

  it("Use this prescription completes step 2: it is summarised, can be changed, and step 3 takes focus", async () => {
    await toStep2();
    await use();
    await waitFor(() => expect(document.activeElement?.id).toBe("s3-h"));
    expect(step(2).className).toContain("is-done");
    expect(step(2).querySelector(".cstep-summary")?.textContent).toBe(
      "Priya SharmaApproved · valid until 10 May 2027",
    );
    expect(step(2).querySelector(".cstep-body")).toBeNull();
    await userEvent.click(within(step(2)).getByRole("button", { name: "Change prescription" }));
    await waitFor(() => expect(document.activeElement?.id).toBe("s2-h"));
    expect(screen.getByRole("radio", { name: /Priya Sharma/ })).toBeChecked();
  });

  it("a past order's prescription is chosen by its own id and summarised by its patient", async () => {
    await toStep2(withRx([PENDING], [PAST]));
    await userEvent.click(screen.getByLabelText("Past order"));
    await use();
    await waitFor(() => expect(document.activeElement?.id).toBe("s3-h"));
    expect(step(2).querySelector(".cstep-summary")?.textContent).toContain("Rakesh Sharma");
    await userEvent.click(within(step(2)).getByRole("button", { name: "Change prescription" }));
    await userEvent.click(await screen.findByLabelText("Past order"));
    expect(screen.getByRole("radio", { name: /From order AAR-2610-00017/ })).toBeChecked();
  });

  it("an uploaded prescription joins Saved, is checked, and is the one used", async () => {
    await toStep2(withRx([APPROVED]));
    await userEvent.click(screen.getByLabelText("Upload new"));
    await userEvent.click(await screen.findByRole("button", { name: "stub send" }));
    const radios = within(step(2))
      .getAllByRole("radio")
      .filter((r) => (r as HTMLInputElement).name === "rx");
    expect(radios.map((r) => (r as HTMLInputElement).checked)).toEqual([true, false]);
    await use();
    await waitFor(() => expect(document.activeElement?.id).toBe("s3-h"));
    expect(step(2).querySelector(".cstep-summary")?.textContent).toContain("Meera Iyer");
  });

  it("with nothing saved or past only the upload panel shows", async () => {
    await toStep2(withRx([], []));
    expect(await screen.findByRole("button", { name: "stub send" })).toBeInTheDocument();
    expect(step(2).querySelector("fieldset")).toBeNull();
  });

  it("a cart with no prescription medicine never shows the step", async () => {
    loaded(viewOf({ addresses: [PRIYA], rx: { needed: false, saved: [APPROVED], past: [] } }));
    page();
    await screen.findByText("Total payable");
    await userEvent.click(screen.getByRole("button", { name: "Deliver to this address" }));
    await waitFor(() => expect(document.activeElement?.id).toBe("s3-h"));
    expect(step(2).querySelector(".cstep-body")).toBeNull();
    expect(step(2).textContent).toContain("No prescription needed");
    expect(screen.queryByLabelText("Saved")).toBeNull();
  });

  it("delivering to a different address after choosing a prescription asks for the prescription again", async () => {
    const other = addressView({ id: "a2", name: "Rakesh Sharma", isDefault: false });
    await toStep2({ ...withRx(), addresses: [PRIYA, other] });
    await use();
    await waitFor(() => expect(document.activeElement?.id).toBe("s3-h"));
    await userEvent.click(within(step(1)).getByRole("button", { name: "Change delivery address" }));
    await userEvent.click(await screen.findByRole("radio", { name: /Rakesh Sharma/ }));
    await userEvent.click(screen.getByRole("button", { name: "Deliver to this address" }));
    await waitFor(() => expect(document.activeElement?.id).toBe("s2-h"));
    expect(step(2).querySelector(".cstep-summary")).toBeNull();
    expect(step(2).querySelector(".cstep-lede")).not.toBeNull();
  });

  it("adds no live region and makes no claim", async () => {
    await toStep2(withRx([APPROVED, PENDING], [PAST]));
    expect(
      document.querySelectorAll("output, [aria-live], [role=status], [role=alert]"),
    ).toHaveLength(0);
    expect(findClaims(text())).toEqual([]);
  });
});
