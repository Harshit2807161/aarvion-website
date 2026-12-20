import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LiveRegion } from "@/components/feedback/live-region";
import { addressView } from "../../../tests/helpers/address";
import { AddressForm } from "./address-form";
import { addAddress } from "./checkout-api";

vi.mock("./checkout-api", () => ({ addAddress: vi.fn() }));
const add = vi.mocked(addAddress);

// `userEvent.type` waits one macrotask per keystroke by default. Each test types about 70
// characters, so on a loaded machine the typing alone outran the 5 s default timeout. With
// `delay: null` the keystrokes are still dispatched one by one, in order, with the same events;
// only the idle waits between them go. A fresh instance per test keeps pointer and keyboard
// state from leaking across tests.
let user: ReturnType<typeof userEvent.setup>;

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
const FILLED = {
  "Full name": "Asha Verma",
  "Mobile number": "98765 43210",
  "Flat, house no., building": "B-12, Green Park",
  "Area, street, sector": "Near the market",
  Pincode: "110016",
  "City or town": "New Delhi",
} as const;

function setup() {
  const onSaved = vi.fn();
  const onCancel = vi.fn();
  const onLimit = vi.fn();
  const view = render(
    <>
      <AddressForm onSaved={onSaved} onCancel={onCancel} onLimit={onLimit} />
      <LiveRegion />
    </>,
  );
  return { onSaved, onCancel, onLimit, ...view };
}
const fill = async (values: Record<string, string>) => {
  for (const [label, value] of Object.entries(values)) {
    await user.type(screen.getByLabelText(label), value);
  }
};
const fillAll = async () => {
  await fill(FILLED);
  await user.selectOptions(screen.getByLabelText("State or union territory"), "Delhi");
};
const save = () => user.click(screen.getByRole("button", { name: "Save and deliver here" }));

beforeEach(() => {
  user = userEvent.setup({ delay: null });
  vi.resetAllMocks();
});

describe("saving an address", () => {
  it("sends what the server's AddressInput takes, then reports the saved address and the new list", async () => {
    const created = addressView({ id: "new1", name: "Asha Verma", isDefault: false });
    add.mockResolvedValue({ ok: true, address: created, addresses: [...SAVED, created] });
    const { onSaved } = setup();
    await fillAll();
    await user.click(screen.getByLabelText("Make this my default address"));
    await save();
    expect(add).toHaveBeenCalledWith({
      name: "Asha Verma",
      mobile: "9876543210",
      line1: "B-12, Green Park",
      line2: "Near the market",
      pincode: "110016",
      city: "New Delhi",
      state: "Delhi",
      makeDefault: true,
    });
    expect(onSaved).toHaveBeenCalledWith({ address: created, addresses: [...SAVED, created] });
    await waitFor(() =>
      expect(document.getElementById("live")?.textContent).toBe("Address saved."),
    );
  });

  it("sends the landmark when there is one", async () => {
    add.mockResolvedValue({ ok: true, address: SAVED[0]!, addresses: SAVED });
    setup();
    await fillAll();
    await user.type(screen.getByLabelText("Landmark (optional)"), "  Metro gate 2 ");
    await save();
    expect(add.mock.calls[0]![0]).toMatchObject({ landmark: "Metro gate 2" });
  });

  it("while it saves, the button says so and a second press sends nothing", async () => {
    let resolve!: (v: Awaited<ReturnType<typeof addAddress>>) => void;
    add.mockReturnValue(new Promise((r) => (resolve = r)));
    setup();
    await fillAll();
    await save();
    const busy = screen.getByRole("button", { name: "Saving…" });
    expect(busy).toHaveAttribute("aria-busy", "true");
    await user.click(busy);
    await user.type(screen.getByLabelText("City or town"), "{Enter}");
    expect(add).toHaveBeenCalledTimes(1);
    resolve({ ok: true, address: SAVED[0]!, addresses: SAVED });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Saving…" })).toBeNull());
  });

  it.each([
    [
      { ok: false as const, error: "address_limit" },
      "You have 10 saved addresses, the most we keep. Choose one of them.",
    ],
    [
      { ok: false as const, error: "rate_limited", retryAfterSec: 1200 },
      "You’ve saved addresses too often. Try again in 20 minutes.",
    ],
    [
      { ok: false as const, error: "rate_limited" },
      "You’ve saved addresses too often. Try again in a few minutes.",
    ],
    [
      { ok: false as const, error: "network" },
      "We couldn’t save that address. Check your connection and try again.",
    ],
    [
      { ok: false as const, error: "unauthenticated" },
      "You’re signed out. Sign in again, then save the address.",
    ],
    [
      { ok: false as const, error: "invalid_request" },
      "Some of what you entered wasn’t accepted. Check each field and try again.",
    ],
    [
      { ok: false as const, error: "forbidden" },
      "We couldn’t save that from this page. Reload the page and try again.",
    ],
  ])(
    "a refusal %j is said in words, kept in the form and spoken once",
    async (failure, message) => {
      add.mockResolvedValue(failure);
      const { onSaved } = setup();
      await fillAll();
      await save();
      // The live region speaks the same sentence, so look in the form for the written one.
      const form = document.querySelector<HTMLElement>("form#co-form")!;
      expect(await within(form).findByText(message)).toBeInTheDocument();
      expect(screen.getByLabelText("Full name")).toHaveValue("Asha Verma");
      expect(onSaved).not.toHaveBeenCalled();
      expect(document.querySelectorAll("[role=alert], [aria-live]")).toHaveLength(1);
      await waitFor(() => expect(document.getElementById("live")?.textContent).toBe(message));
    },
  );

  it("moves focus to the written refusal, so a keyboard user is told where to look", async () => {
    add.mockResolvedValue({ ok: false, error: "network" });
    setup();
    await fillAll();
    await save();
    const note = await screen.findByText(/couldn’t save that address/);
    await waitFor(() => expect(document.activeElement).toBe(note.closest(".note")));
    expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");
  });

  it("a signed-out refusal offers a sign-in link that returns to /checkout", async () => {
    add.mockResolvedValue({ ok: false, error: "unauthenticated" });
    setup();
    await fillAll();
    await save();
    const link = await screen.findByRole("link", { name: "Sign in" });
    expect(link.getAttribute("href")).toBe("/login?next=%2Fcheckout");
  });

  it("a full address book asks the page to re-read the list, and keeps what was typed", async () => {
    add.mockResolvedValue({ ok: false, error: "address_limit" });
    const { onLimit } = setup();
    await fillAll();
    await save();
    await waitFor(() => expect(onLimit).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText("Full name")).toHaveValue("Asha Verma");
  });

  it("only a full address book asks for a re-read", async () => {
    add.mockResolvedValue({ ok: false, error: "network" });
    const { onLimit } = setup();
    await fillAll();
    await save();
    await screen.findByText(/couldn’t save that address/);
    expect(onLimit).not.toHaveBeenCalled();
  });
});
