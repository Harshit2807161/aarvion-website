import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addressView } from "../../../tests/helpers/address";
import { findClaims } from "../../../tests/helpers/claims";
import { SIGNED_IN_EVENT } from "@/components/auth/events";
import { fetchSessionState } from "@/components/auth/session-state";
import { Toaster } from "@/components/feedback/toast";
import type { AddressView } from "@/server/account/addresses";
import {
  addAddress,
  deleteAddress,
  listAddresses,
  setDefaultAddress,
  updateAddress,
} from "./account-api";
import { ACCOUNT_COPY as C } from "./account-copy";
import { AddressesPage } from "./addresses-page";

const announce = vi.hoisted(() => vi.fn());
const clearAnnouncement = vi.hoisted(() => vi.fn());
vi.mock("@/components/feedback/live-region", () => ({ announce, clearAnnouncement }));
const openLogin = vi.hoisted(() => vi.fn());
vi.mock("@/components/auth/account-pill", () => ({ openLogin }));
vi.mock("@/components/auth/session-state", () => ({ fetchSessionState: vi.fn() }));
vi.mock("./account-api", () => ({
  listAddresses: vi.fn(),
  addAddress: vi.fn(),
  updateAddress: vi.fn(),
  deleteAddress: vi.fn(),
  setDefaultAddress: vi.fn(),
}));
const session = vi.mocked(fetchSessionState);
const list = vi.mocked(listAddresses);
const add = vi.mocked(addAddress);
const update = vi.mocked(updateAddress);
const del = vi.mocked(deleteAddress);
const makeDefault = vi.mocked(setDefaultAddress);

const id = (n: number) => String(n).padStart(24, "a");
const PRIYA = addressView({ id: id(1), name: "Priya Sharma", isDefault: true });
const RAVI = addressView({
  id: id(2),
  name: "Ravi Kumar",
  mobile: "9123456780",
  line1: "12 Park Street",
  line2: "Salt Lake",
  landmark: "Opposite the post office",
  pincode: "700091",
  city: "Kolkata",
  state: "West Bengal",
  isDefault: false,
});
const IN = { state: "in", name: "Priya", id: "u1" } as const;
const text = () => document.body.textContent!.replace(/\s+/g, " ");
/** Effects flushed first, so the watch's listener is attached before the event (docs/dev/testing.md). */
const wake = async () => {
  await act(async () => {});
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
};
const card = (name: string) =>
  screen.getByText(name, { selector: ".card-title" }).closest("li") as HTMLElement;
const toastEl = () => document.querySelector(".toast") as HTMLElement | null;
const editBtn = (name: string) => within(card(name)).getByRole("button", { name: /^Edit/ });
const removeBtn = (name: string) => within(card(name)).getByRole("button", { name: /^Remove/ });
const defaultBtn = (name: string) =>
  within(card(name)).getByRole("button", { name: /^Set as default/ });
const undoBtn = () => within(toastEl()!).getByRole("button", { name: "Undo" });
const book = (n: number): AddressView[] =>
  Array.from({ length: n }, (_, i) =>
    addressView({ id: id(i + 1), name: `Person ${i + 1}`, isDefault: i === 0 }),
  );

/** Fills the open form as Meera Iyer of Bengaluru. */
async function fillNew(mobile: string) {
  const type = (label: string, v: string) => userEvent.type(screen.getByLabelText(label), v);
  await type("Full name", "Meera Iyer");
  await type("Mobile number", mobile);
  await type("Flat, house no., building", "7 Lake View");
  await type("Area, street, sector", "Indiranagar");
  await type("Pincode", "560038");
  await type("City or town", "Bengaluru");
  await userEvent.selectOptions(screen.getByLabelText("State or union territory"), "Karnataka");
}

async function renderPage(addresses: AddressView[] = [PRIYA, RAVI]) {
  session.mockResolvedValue(IN);
  list.mockResolvedValue({ ok: true, addresses });
  const view = render(
    <>
      <AddressesPage />
      <Toaster />
    </>,
  );
  await screen.findByRole("heading", { name: "Addresses" });
  return view;
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("AddressesPage: loading and signing in", () => {
  it("is busy while it asks, and never asks for addresses when signed out", async () => {
    session.mockResolvedValue({ state: "out" });
    const { container } = render(<AddressesPage />);
    expect(container.querySelector("[aria-busy=true]")).toHaveTextContent(C.loading);
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
    const link = screen.getByRole("link", { name: C.signIn });
    expect(link.getAttribute("href")).toBe("/login?next=%2Faccount%2Faddresses");
    await userEvent.click(link);
    expect(openLogin).toHaveBeenCalledWith("/account/addresses", expect.anything());
  });

  it("a 401 from the list shows the sign-in panel; a failed read says so and retries", async () => {
    session.mockResolvedValue(IN);
    list.mockResolvedValueOnce({ ok: false, error: "unauthenticated" });
    const { unmount } = render(<AddressesPage />);
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    unmount();

    list.mockResolvedValueOnce({ ok: false, error: "network" });
    render(<AddressesPage />);
    expect(await screen.findByText(C.failed)).toBeInTheDocument();
    list.mockResolvedValue({ ok: true, addresses: [PRIYA] });
    await userEvent.click(screen.getByRole("button", { name: C.retry }));
    expect(await screen.findByRole("heading", { name: "Addresses" })).toBeInTheDocument();
  });
});

describe("AddressesPage: the list", () => {
  it("lists the default first with its tag, the lines, and the mobile as +91 98765 43210", async () => {
    await renderPage();
    const cards = screen.getAllByRole("listitem").filter((li) => li.matches(".card"));
    expect(cards).toHaveLength(2);
    expect(within(cards[0]!).getByText("Priya Sharma")).toBeInTheDocument();
    expect(text()).toContain("2 of 10 saved. The default is picked first at checkout.");
    expect(cards[0]).toHaveClass("is-default");
    expect(within(cards[0]!).getByText("Default")).toHaveClass("tag");
    expect(cards[1]).not.toHaveClass("is-default");
    expect(within(cards[1]!).queryByText("Default")).toBeNull();
    const lines = cards[0]!.querySelector("address")!;
    expect(lines.textContent).toContain("Flat 302, Sunrise Apartments, Sector 9, Dwarka");
    expect(lines.textContent).toContain("New Delhi, Delhi 110075");
    expect(lines.textContent).toContain("+91 98765 43210");
    expect(cards[1]!.querySelector("address")!.textContent).toContain(
      "12 Park Street, Salt Lake, Opposite the post office",
    );
  });

  it("an empty book shows 'No saved addresses yet' and the Add address button", async () => {
    await renderPage([]);
    expect(screen.getByText("No saved addresses yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add address" })).toBeEnabled();
    expect(document.querySelector(".cards")).toBeNull();
  });

  it("the actions have the prototype's screen-reader suffixes", async () => {
    await renderPage();
    const ravi = card("Ravi Kumar");
    expect(
      within(ravi).getByRole("button", { name: "Edit Ravi Kumar’s address" }),
    ).toBeInTheDocument();
    expect(
      within(ravi).getByRole("button", { name: /^Set as default\s?: Ravi Kumar$/ }),
    ).toBeInTheDocument();
    expect(
      within(ravi).getByRole("button", { name: "Remove Ravi Kumar’s address" }),
    ).toBeInTheDocument();
  });

  it("Remove is not offered on the default while there is another card, and is when it is alone", async () => {
    const { unmount } = await renderPage();
    const priya = card("Priya Sharma");
    expect(within(priya).queryByRole("button", { name: /^Remove/ })).toBeNull();
    expect(within(priya).queryByRole("button", { name: /^Set as default/ })).toBeNull();
    expect(within(priya).getByRole("button", { name: /^Edit/ })).toBeInTheDocument();
    unmount();
    await renderPage([PRIYA]);
    expect(removeBtn("Priya Sharma")).toBeInTheDocument();
  });

  it("with 10 saved, Add address is disabled", async () => {
    await renderPage(book(10));
    expect(screen.getByRole("button", { name: "Add address" })).toBeDisabled();
    expect(text()).toContain("10 of 10 saved");
  });
});

describe("AddressesPage: add", () => {
  it("opens the form with its title focused, and Cancel closes it back to Add address", async () => {
    await renderPage();
    const open = screen.getByRole("button", { name: "Add address" });
    expect(open).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(open);
    const title = screen.getByRole("heading", { name: "New address" });
    expect(title).toHaveAttribute("tabindex", "-1");
    expect(title).toHaveFocus();
    expect(open).toHaveAttribute("aria-expanded", "true");
    expect(open.getAttribute("aria-controls")).toBe(document.querySelector("form")!.id);
    expect(screen.getByRole("button", { name: "Save address" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.querySelector("form")).toBeNull();
    expect(open).toHaveAttribute("aria-expanded", "false");
    expect(open).toHaveFocus();
  });

  it("saves through addAddress, toasts once ('Address saved'), and focuses the new card's Edit", async () => {
    await renderPage([PRIYA]);
    const saved = addressView({ id: id(3), name: "Meera Iyer", isDefault: false });
    add.mockResolvedValue({ ok: true, address: saved, addresses: [PRIYA, saved] });
    await userEvent.click(screen.getByRole("button", { name: "Add address" }));
    await fillNew("98765 43210");
    await userEvent.click(screen.getByRole("button", { name: "Save address" }));
    await waitFor(() => expect(toastEl()).toHaveTextContent("Address saved"));
    expect(add).toHaveBeenCalledWith({
      name: "Meera Iyer",
      mobile: "9876543210",
      line1: "7 Lake View",
      line2: "Indiranagar",
      pincode: "560038",
      city: "Bengaluru",
      state: "Karnataka",
      makeDefault: false,
    });
    // The form's own "Address saved." is off: one sentence in the live region, not two.
    expect(announce).toHaveBeenCalledWith("Address saved");
    expect(announce).not.toHaveBeenCalledWith("Address saved.");
    expect(document.querySelector("form")).toBeNull();
    expect(screen.getByText("Meera Iyer", { selector: ".card-title" })).toBeInTheDocument();
    expect(text()).toContain("2 of 10 saved");
    expect(document.activeElement).toBe(editBtn("Meera Iyer"));
  });

  it("a full book on save re-reads the list and says so, and the typed text stays", async () => {
    await renderPage([PRIYA]);
    add.mockResolvedValue({ ok: false, error: "address_limit" });
    list.mockResolvedValue({ ok: true, addresses: book(10) });
    await userEvent.click(screen.getByRole("button", { name: "Add address" }));
    await fillNew("9876543210");
    await userEvent.click(screen.getByRole("button", { name: "Save address" }));
    await waitFor(() => expect(toastEl()).toHaveTextContent(C.bookFull));
    expect(screen.getByRole("button", { name: "Add address" })).toBeDisabled();
    expect(text()).toContain("10 of 10 saved");
    expect(screen.getByLabelText("Full name")).toHaveValue("Meera Iyer");
    expect(screen.getByLabelText("City or town")).toHaveValue("Bengaluru");
    // The checkout's "Choose one of them" is not said here.
    expect(document.querySelector(".note--bad")).toBeNull();
  });
});

describe("AddressesPage: edit", () => {
  it("pre-fills, saves through updateAddress, toasts 'Address updated' and returns focus to that Edit", async () => {
    await renderPage();
    const changed = { ...RAVI, city: "Howrah" };
    update.mockResolvedValue({ ok: true, address: changed, addresses: [PRIYA, changed] });
    await userEvent.click(editBtn("Ravi Kumar"));
    const title = screen.getByRole("heading", { name: "Edit address" });
    expect(title).toHaveFocus();
    expect(screen.getByLabelText("Full name")).toHaveValue("Ravi Kumar");
    expect(screen.getByLabelText("Landmark (optional)")).toHaveValue("Opposite the post office");
    expect(screen.getByLabelText("State or union territory")).toHaveValue("West Bengal");
    await userEvent.clear(screen.getByLabelText("City or town"));
    await userEvent.type(screen.getByLabelText("City or town"), "Howrah");
    await userEvent.click(screen.getByRole("button", { name: "Save address" }));
    await waitFor(() => expect(toastEl()).toHaveTextContent("Address updated"));
    expect(update).toHaveBeenCalledWith(
      RAVI.id,
      expect.objectContaining({ city: "Howrah", name: "Ravi Kumar", makeDefault: false }),
    );
    expect(add).not.toHaveBeenCalled();
    expect(document.querySelector("form")).toBeNull();
    expect(card("Ravi Kumar").textContent).toContain("Howrah");
    expect(document.activeElement).toBe(editBtn("Ravi Kumar"));
  });

  it("a 404 on save closes the form, re-reads the list and says the address was already removed", async () => {
    await renderPage();
    update.mockResolvedValue({ ok: false, error: "not_found" });
    list.mockResolvedValue({ ok: true, addresses: [PRIYA] });
    await userEvent.click(editBtn("Ravi Kumar"));
    await userEvent.click(screen.getByRole("button", { name: "Save address" }));
    await waitFor(() => expect(toastEl()).toHaveTextContent("This address was already removed."));
    expect(list).toHaveBeenCalledTimes(2);
    expect(document.querySelector("form")).toBeNull();
    expect(screen.queryByText("Ravi Kumar", { selector: ".card-title" })).toBeNull();
    expect(text()).toContain("1 of 10 saved");
    // The form's own refusal note and announcement are not added to the toast's.
    expect(announce).not.toHaveBeenCalledWith(expect.stringContaining("couldn’t save"));
  });

  it("a refusal the page does not take stays in the form, with what was typed", async () => {
    await renderPage();
    update.mockResolvedValue({ ok: false, error: "network" });
    await userEvent.click(editBtn("Ravi Kumar"));
    await userEvent.click(screen.getByRole("button", { name: "Save address" }));
    expect(await screen.findByText(/couldn’t save that address/)).toBeInTheDocument();
    expect(screen.getByLabelText("Full name")).toHaveValue("Ravi Kumar");
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("a 401 on save shows the sign-in panel and no address text", async () => {
    await renderPage();
    update.mockResolvedValue({ ok: false, error: "unauthenticated" });
    await userEvent.click(editBtn("Ravi Kumar"));
    await userEvent.click(screen.getByRole("button", { name: "Save address" }));
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    expect(text()).not.toContain("Ravi");
    expect(clearAnnouncement).toHaveBeenCalled();
  });
});

describe("AddressesPage: set as default", () => {
  it("makes the card the default, toasts the name and focuses its Edit", async () => {
    await renderPage();
    const after = [
      { ...RAVI, isDefault: true },
      { ...PRIYA, isDefault: false },
    ];
    makeDefault.mockResolvedValue({ ok: true, addresses: after });
    await userEvent.click(defaultBtn("Ravi Kumar"));
    await waitFor(() =>
      expect(toastEl()).toHaveTextContent("Ravi Kumar’s address is now the default"),
    );
    expect(makeDefault).toHaveBeenCalledWith(RAVI.id);
    const first = screen.getAllByRole("listitem").find((li) => li.matches(".card"))!;
    expect(within(first).getByText("Ravi Kumar")).toBeInTheDocument();
    expect(within(first).getByText("Default")).toBeInTheDocument();
    expect(document.activeElement).toBe(editBtn("Ravi Kumar"));
  });

  it("a failure with no connection says so and changes nothing", async () => {
    await renderPage();
    makeDefault.mockResolvedValue({ ok: false, error: "network" });
    await userEvent.click(defaultBtn("Ravi Kumar"));
    await waitFor(() => expect(toastEl()).toHaveTextContent(C.actionFailed));
    expect(card("Priya Sharma")).toHaveClass("is-default");
  });
});

describe("AddressesPage: remove and Undo", () => {
  it("removes, toasts 'Address removed' with Undo and focuses Add address", async () => {
    await renderPage();
    del.mockResolvedValue({ ok: true, addresses: [PRIYA] });
    await userEvent.click(removeBtn("Ravi Kumar"));
    await waitFor(() => expect(toastEl()).toHaveTextContent("Address removed"));
    expect(del).toHaveBeenCalledWith(RAVI.id);
    expect(within(toastEl()!).getByRole("button", { name: "Undo" })).toBeInTheDocument();
    expect(screen.queryByText("Ravi Kumar", { selector: ".card-title" })).toBeNull();
    expect(text()).toContain("1 of 10 saved");
    expect(screen.getByRole("button", { name: "Add address" })).toHaveFocus();
  });

  it("Undo adds the removed fields back with its old default flag, and focuses the card's Edit", async () => {
    await renderPage();
    del.mockResolvedValue({ ok: true, addresses: [PRIYA] });
    await userEvent.click(removeBtn("Ravi Kumar"));
    await waitFor(() => expect(toastEl()).toHaveTextContent("Address removed"));
    const back = { ...RAVI, id: id(9) };
    add.mockResolvedValue({ ok: true, address: back, addresses: [PRIYA, back] });
    await userEvent.click(undoBtn());
    await waitFor(() => expect(card("Ravi Kumar")).toBeInTheDocument());
    expect(add).toHaveBeenCalledWith({
      name: "Ravi Kumar",
      mobile: "9123456780",
      line1: "12 Park Street",
      line2: "Salt Lake",
      landmark: "Opposite the post office",
      pincode: "700091",
      city: "Kolkata",
      state: "West Bengal",
      makeDefault: false,
    });
    expect(document.activeElement).toBe(editBtn("Ravi Kumar"));
  });

  it("removing the only (default) address, then Undo, puts it back as the default", async () => {
    await renderPage([PRIYA]);
    del.mockResolvedValue({ ok: true, addresses: [] });
    await userEvent.click(removeBtn("Priya Sharma"));
    await waitFor(() => expect(screen.getByText("No saved addresses yet")).toBeInTheDocument());
    add.mockResolvedValue({ ok: true, address: PRIYA, addresses: [PRIYA] });
    await userEvent.click(undoBtn());
    await waitFor(() => expect(card("Priya Sharma")).toBeInTheDocument());
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ makeDefault: true }));
    expect(add.mock.calls[0]![0]).not.toHaveProperty("id");
    expect(add.mock.calls[0]![0]).not.toHaveProperty("isDefault");
  });

  it("a full book on Undo says the address could not be put back", async () => {
    await renderPage();
    del.mockResolvedValue({ ok: true, addresses: [PRIYA] });
    await userEvent.click(removeBtn("Ravi Kumar"));
    await waitFor(() => expect(toastEl()).toHaveTextContent("Address removed"));
    add.mockResolvedValue({ ok: false, error: "address_limit" });
    await userEvent.click(undoBtn());
    await waitFor(() =>
      expect(toastEl()).toHaveTextContent(
        "Your address book is full, so the address couldn’t be put back.",
      ),
    );
    expect(screen.queryByText("Ravi Kumar", { selector: ".card-title" })).toBeNull();
  });

  it.each([
    ["Set as default", defaultBtn, makeDefault],
    ["Remove", removeBtn, del],
  ] as const)(
    "a 404 on %s re-reads the list and says the address was already removed",
    async (_n, btn, call) => {
      await renderPage();
      call.mockResolvedValue({ ok: false, error: "not_found" });
      list.mockResolvedValue({ ok: true, addresses: [PRIYA] });
      await userEvent.click(btn("Ravi Kumar"));
      await waitFor(() => expect(toastEl()).toHaveTextContent("This address was already removed."));
      expect(list).toHaveBeenCalledTimes(2);
      expect(screen.queryByText("Ravi Kumar", { selector: ".card-title" })).toBeNull();
      expect(screen.getByRole("button", { name: "Add address" })).toHaveFocus();
    },
  );
});

describe("AddressesPage: the session watch and late answers", () => {
  it("a session that ended elsewhere replaces the page with the panel and leaves no address text", async () => {
    await renderPage();
    del.mockResolvedValue({ ok: true, addresses: [PRIYA] });
    await userEvent.click(removeBtn("Ravi Kumar"));
    await waitFor(() => expect(toastEl()).toHaveTextContent("Address removed"));
    session.mockResolvedValue({ state: "out" });
    await wake();
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    expect(clearAnnouncement).toHaveBeenCalled();
    // The toast says a name; it leaves with the page (after its short fade).
    await waitFor(() => expect(toastEl()).toBeNull());
    expect(text()).not.toMatch(/Priya|Ravi|Park Street|Dwarka|98765/);
  });

  it("a different user signing in on this tab replaces the page too", async () => {
    await renderPage();
    session.mockResolvedValue({ state: "in", name: "Other", id: "u2" });
    await wake();
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    expect(text()).not.toMatch(/Priya|Ravi|Dwarka/);
  });

  it("a remove answered after the page signed out shows no toast, no data, and speaks nothing", async () => {
    await renderPage();
    let finish!: (v: Awaited<ReturnType<typeof deleteAddress>>) => void;
    del.mockReturnValue(new Promise((r) => (finish = r)));
    await userEvent.click(removeBtn("Ravi Kumar"));
    session.mockResolvedValue({ state: "out" });
    await wake();
    await screen.findByRole("heading", { name: C.signedOutTitle });
    announce.mockClear();
    await act(async () => finish({ ok: true, addresses: [PRIYA] }));
    expect(toastEl()).toBeNull();
    expect(announce).not.toHaveBeenCalled();
    expect(text()).not.toMatch(/Priya|Ravi/);
  });

  it("a save answered after the user changed is dropped: no toast, no announcement, no cards", async () => {
    await renderPage();
    let finish!: (v: Awaited<ReturnType<typeof updateAddress>>) => void;
    update.mockReturnValue(new Promise((r) => (finish = r)));
    await userEvent.click(editBtn("Ravi Kumar"));
    await userEvent.click(screen.getByRole("button", { name: "Save address" }));
    session.mockResolvedValue({ state: "in", name: "Other", id: "u2" });
    await wake();
    await screen.findByRole("heading", { name: C.signedOutTitle });
    announce.mockClear();
    await act(async () => finish({ ok: true, address: RAVI, addresses: [PRIYA, RAVI] }));
    expect(toastEl()).toBeNull();
    expect(announce).not.toHaveBeenCalled();
    expect(text()).not.toMatch(/Priya|Ravi/);
  });

  it("a refusal answered after unmount says nothing", async () => {
    const { unmount } = await renderPage();
    let finish!: (v: Awaited<ReturnType<typeof updateAddress>>) => void;
    update.mockReturnValue(new Promise((r) => (finish = r)));
    await userEvent.click(editBtn("Ravi Kumar"));
    await userEvent.click(screen.getByRole("button", { name: "Save address" }));
    unmount();
    announce.mockClear();
    await act(async () => finish({ ok: false, error: "network" }));
    expect(announce).not.toHaveBeenCalled();
  });

  it("the same user waking the tab changes nothing", async () => {
    await renderPage();
    await wake();
    expect(screen.getByRole("heading", { name: "Addresses" })).toBeInTheDocument();
    expect(card("Priya Sharma")).toBeInTheDocument();
  });
});

describe("AddressesPage: focus, aria-expanded and ordering", () => {
  const heading = () => screen.getByRole("heading", { name: "Addresses" });

  it("Add address says it is expanded only for a new address, not while an Edit form is open", async () => {
    await renderPage();
    const open = screen.getByRole("button", { name: "Add address" });
    await userEvent.click(editBtn("Ravi Kumar"));
    expect(open).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(open);
    expect(open).toHaveAttribute("aria-expanded", "true");
  });

  it("cancelling an edit returns focus to that card's Edit", async () => {
    await renderPage();
    await userEvent.click(editBtn("Ravi Kumar"));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(editBtn("Ravi Kumar"));
  });

  it("with 10 saved, cancelling an edit and a 404 on one keep focus on the page, not the body", async () => {
    const full = book(10);
    await renderPage(full);
    await userEvent.click(editBtn("Person 2"));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(editBtn("Person 2"));
    await userEvent.click(editBtn("Person 2"));
    update.mockResolvedValue({ ok: false, error: "not_found" });
    list.mockResolvedValue({ ok: true, addresses: full.slice(0, 9) });
    await userEvent.click(screen.getByRole("button", { name: "Save address" }));
    await waitFor(() => expect(toastEl()).toHaveTextContent("This address was already removed."));
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(heading());
  });

  it("a failed Undo puts focus on Add address, not nowhere", async () => {
    await renderPage();
    del.mockResolvedValue({ ok: true, addresses: [PRIYA] });
    await userEvent.click(removeBtn("Ravi Kumar"));
    await waitFor(() => expect(toastEl()).toHaveTextContent("Address removed"));
    add.mockResolvedValue({ ok: false, error: "network" });
    await userEvent.click(undoBtn());
    await waitFor(() => expect(toastEl()).toHaveTextContent(C.actionFailed));
    expect(screen.getByRole("button", { name: "Add address" })).toHaveFocus();
  });

  it("a list read that answers after a newer change is dropped", async () => {
    await renderPage();
    makeDefault.mockResolvedValue({ ok: false, error: "not_found" });
    let finish!: (v: Awaited<ReturnType<typeof listAddresses>>) => void;
    list.mockReturnValue(new Promise((r) => (finish = r)));
    await userEvent.click(defaultBtn("Ravi Kumar"));
    await waitFor(() => expect(toastEl()).toHaveTextContent("This address was already removed."));
    del.mockResolvedValue({ ok: true, addresses: [PRIYA] });
    await userEvent.click(removeBtn("Ravi Kumar"));
    await waitFor(() =>
      expect(screen.queryByText("Ravi Kumar", { selector: ".card-title" })).toBeNull(),
    );
    await act(async () => finish({ ok: true, addresses: [PRIYA, RAVI] }));
    expect(screen.queryByText("Ravi Kumar", { selector: ".card-title" })).toBeNull();
    expect(text()).toContain("1 of 10 saved");
  });
});

describe("AddressesPage: copy", () => {
  it("makes no health or efficacy claims", async () => {
    await renderPage();
    expect(findClaims(text())).toEqual([]);
    expect(
      findClaims(
        Object.values(C)
          .map((v) => (typeof v === "function" ? v("Asha", "Asha") : v))
          .join(" "),
      ),
    ).toEqual([]);
  });
});

describe("AddressesPage: who, and failures (P12 M1, M2)", () => {
  it("a session without a user id is a failure: no book is asked for or shown", async () => {
    session.mockResolvedValue({ state: "in", name: "Priya" });
    render(<AddressesPage />);
    expect(await screen.findByText(C.failed)).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  });

  it("another user signing in in place clears what the live region said", async () => {
    await renderPage();
    clearAnnouncement.mockClear();
    session.mockResolvedValue({ state: "in", name: "Ravi", id: "u2" });
    list.mockResolvedValue({ ok: true, addresses: [RAVI] });
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    await waitFor(() => expect(screen.queryByText("Priya Sharma")).toBeNull());
    expect(clearAnnouncement).toHaveBeenCalled();
  });

  it("a failure is spoken every time, and Try again puts focus on the result", async () => {
    session.mockResolvedValue({ state: "unknown" });
    render(<AddressesPage />);
    await screen.findByText(C.failed);
    expect(announce).toHaveBeenCalledWith(C.failed);
    await userEvent.click(screen.getByRole("button", { name: C.retry }));
    await waitFor(() => expect(screen.getByText(C.failed).closest("p")).toHaveFocus());
    expect(announce).toHaveBeenCalledTimes(2);
  });
});

describe("AddressesPage: an answer older than one applied (P8 follow-up)", () => {
  it("a save answered after a newer change says nothing and moves no focus", async () => {
    await renderPage();
    let finish!: (v: Awaited<ReturnType<typeof addAddress>>) => void;
    add.mockReturnValue(new Promise((r) => (finish = r)));
    await userEvent.click(screen.getByRole("button", { name: "Add address" }));
    await fillNew("9876501234");
    await userEvent.click(screen.getByRole("button", { name: "Save address" }));
    makeDefault.mockResolvedValue({
      ok: true,
      addresses: [
        { ...RAVI, isDefault: true },
        { ...PRIYA, isDefault: false },
      ],
    });
    await userEvent.click(defaultBtn("Ravi Kumar"));
    await waitFor(() =>
      expect(toastEl()).toHaveTextContent("Ravi Kumar’s address is now the default"),
    );
    const focused = document.activeElement;
    const meera = addressView({ id: id(3), name: "Meera Iyer", isDefault: false });
    await act(async () => finish({ ok: true, address: meera, addresses: [PRIYA, RAVI, meera] }));
    expect(toastEl()).not.toHaveTextContent("Address saved");
    expect(document.activeElement).toBe(focused);
    expect(screen.queryByText("Meera Iyer", { selector: ".card-title" })).toBeNull();
  });
});

describe("AddressesPage: focus after a 401 from an action (carry 12)", () => {
  it("lands on the panel's Sign in", async () => {
    await renderPage();
    del.mockResolvedValue({ ok: false, error: "unauthenticated" });
    await userEvent.click(removeBtn("Ravi Kumar"));
    await waitFor(() => expect(screen.getByRole("link", { name: C.signIn })).toHaveFocus());
  });
});

describe("AddressesPage: the Default tag (P12 visual check)", () => {
  it("draws the prototype's dot, hidden from screen readers", async () => {
    await renderPage();
    const tag = within(card("Priya Sharma")).getByText(C.defaultTag);
    expect(tag).toHaveClass("tag", "tag--ok");
    expect(tag.querySelector('.tag-dot[aria-hidden="true"]')).not.toBeNull();
  });
});

describe("AddressesPage: a dropped answer still closes its form (P12 fix review)", () => {
  it("a save answered after a newer change closes the form and leaves no typed text", async () => {
    await renderPage();
    let finish!: (v: Awaited<ReturnType<typeof addAddress>>) => void;
    add.mockReturnValue(new Promise((r) => (finish = r)));
    await userEvent.click(screen.getByRole("button", { name: "Add address" }));
    await fillNew("9876501234");
    await userEvent.click(screen.getByRole("button", { name: "Save address" }));
    makeDefault.mockResolvedValue({
      ok: true,
      addresses: [
        { ...RAVI, isDefault: true },
        { ...PRIYA, isDefault: false },
      ],
    });
    await userEvent.click(defaultBtn("Ravi Kumar"));
    await waitFor(() => expect(toastEl()).toHaveTextContent("now the default"));
    const meera = addressView({ id: id(3), name: "Meera Iyer", isDefault: false });
    await act(async () => finish({ ok: true, address: meera, addresses: [PRIYA, RAVI, meera] }));
    expect(screen.queryByRole("button", { name: "Save address" })).toBeNull();
    expect(screen.queryByDisplayValue("Meera Iyer")).toBeNull();
    expect(screen.queryByDisplayValue("7 Lake View")).toBeNull();
  });
});
