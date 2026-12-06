import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { APPROVED, EXPIRED, PAST, PENDING, REJECTED } from "../../../tests/helpers/checkout-rx";
import { findClaims } from "../../../tests/helpers/claims";
import type { CheckoutPastRx, CheckoutRxOption, CheckoutView } from "@/server/orders/checkout";
import type { RxUploadFormProps } from "@/components/rx/rx-upload-form";
import { RxStep } from "./rx-step";

// R6's form has its own tests; here a stand-in.
function StubForm({ onCancel }: RxUploadFormProps) {
  return (
    <form id="rx-form">
      <button type="button" onClick={onCancel}>
        stub cancel
      </button>
    </form>
  );
}
vi.mock("@/components/rx/load-rx-upload-form", () => ({
  loadRxUploadForm: () => Promise.resolve(StubForm),
}));

const LINES = [{ name: "Sacuwin 100" }, { name: "Bemptor-180" }];

type Rx = CheckoutView["rx"];
const rxOf = (saved: CheckoutRxOption[], past: CheckoutPastRx[] = []): Rx => ({
  needed: true,
  saved,
  past,
});

function setup(rx: Rx, over: { rxLines?: { name: string }[]; chosenId?: string | null } = {}) {
  const onChosen = vi.fn();
  const onUploaded = vi.fn();
  const view = render(
    <RxStep
      rx={rx}
      rxLines={over.rxLines ?? LINES}
      chosenId={over.chosenId}
      onChosen={onChosen}
      onUploaded={onUploaded}
    />,
  );
  return { onChosen, onUploaded, ...view };
}
const text = () => document.body.textContent!.replace(/\s+/g, " ");
const radios = (name: string) =>
  within(screen.getByRole("group", { name })).getAllByRole("radio") as HTMLInputElement[];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the lede", () => {
  it("counts the prescription medicines and names them", () => {
    setup(rxOf([APPROVED]));
    expect(text()).toContain(
      "Your order has 2 prescription medicines: Sacuwin 100, Bemptor-180. A pharmacist checks that the prescription covers each one before we pack.",
    );
  });
  it("says medicine for one", () => {
    setup(rxOf([APPROVED]), { rxLines: [{ name: "Sacuwin 100" }] });
    expect(text()).toContain("Your order has 1 prescription medicine: Sacuwin 100.");
  });
});

describe("the modes", () => {
  it("offers Saved, Upload new and Past order, Saved first", () => {
    setup(rxOf([APPROVED], PAST));
    const modes = within(
      screen.getByRole("group", { name: "Where is your prescription?" }),
    ).getAllByRole("radio");
    expect(modes.map((r) => (r as HTMLInputElement).labels?.[0]?.textContent)).toEqual([
      "Saved",
      "Upload new",
      "Past order",
    ]);
    expect((modes[0] as HTMLInputElement).checked).toBe(true);
    expect(document.querySelector("fieldset.seg")).not.toBeNull();
  });
  it("leaves out Past order when there is none, and Saved when nothing is saved", () => {
    setup(rxOf([APPROVED]));
    expect(screen.queryByLabelText("Past order")).toBeNull();
    expect(screen.getByLabelText("Saved")).toBeTruthy();
  });
  it("preselects Upload new when nothing is saved but a past order exists", async () => {
    setup(rxOf([], PAST));
    expect(screen.queryByLabelText("Saved")).toBeNull();
    expect((screen.getByLabelText("Upload new") as HTMLInputElement).checked).toBe(true);
    expect(await screen.findByRole("button", { name: "stub cancel" })).toBeTruthy();
  });
  it("shows only the upload panel, with no mode choice, when nothing is saved or past", async () => {
    setup(rxOf([]));
    expect(await screen.findByRole("button", { name: "stub cancel" })).toBeTruthy();
    expect(document.querySelector("fieldset.seg")).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button", { name: "Use this prescription" })).toBeNull();
  });
  it("renders only the panel of the chosen mode, so nothing hidden can be tabbed to", async () => {
    setup(rxOf([APPROVED], PAST));
    expect(screen.queryByRole("group", { name: "Prescriptions from past orders" })).toBeNull();
    await userEvent.click(screen.getByLabelText("Past order"));
    expect(screen.queryByRole("group", { name: "Your saved prescriptions" })).toBeNull();
    expect(screen.getByRole("group", { name: "Prescriptions from past orders" })).toBeTruthy();
    expect(document.querySelectorAll("[hidden]")).toHaveLength(0);
  });
});
describe("saved prescriptions", () => {
  it("preselects the first usable one and sends it with Use this prescription", async () => {
    const { onChosen } = setup(rxOf([EXPIRED, APPROVED, PENDING]));
    expect(radios("Your saved prescriptions").map((r) => r.checked)).toEqual([false, true, false]);
    await userEvent.click(screen.getByRole("button", { name: "Use this prescription" }));
    expect(onChosen).toHaveBeenCalledWith(APPROVED.id);
  });
  it("sends a pending prescription once it is selected", async () => {
    const { onChosen } = setup(rxOf([APPROVED, PENDING]));
    await userEvent.click(radios("Your saved prescriptions")[1]!);
    await userEvent.click(screen.getByRole("button", { name: "Use this prescription" }));
    expect(onChosen).toHaveBeenCalledWith(PENDING.id);
    expect(onChosen).toHaveBeenCalledTimes(1);
  });
  it("comes back to the one already chosen", () => {
    setup(rxOf([APPROVED, PENDING]), { chosenId: PENDING.id });
    expect(radios("Your saved prescriptions").map((r) => r.checked)).toEqual([false, true]);
  });
  it("offers no Use button when nothing saved is usable", () => {
    setup(rxOf([EXPIRED, REJECTED]));
    expect(screen.queryByRole("button", { name: "Use this prescription" })).toBeNull();
    expect(radios("Your saved prescriptions").every((r) => r.disabled)).toBe(true);
  });
});

describe("past orders", () => {
  it("names the order, the patient, the items and the day, and resolves to the rxId", async () => {
    const { onChosen } = setup(rxOf([APPROVED], PAST));
    await userEvent.click(screen.getByLabelText("Past order"));
    const [first, second] = radios("Prescriptions from past orders");
    const label = first!.closest("label.opt.opt-rx")!;
    expect(label.querySelector(".opt-title")?.textContent).toBe("From order AAR-2610-00017");
    expect(label.querySelector(".opt-title .mono")?.textContent).toBe("AAR-2610-00017");
    expect(label.querySelector(".opt-text")?.textContent).toBe(
      "Rakesh Sharma · Bemptor-180, Vildage-M 50/500 · ordered 22 Oct 2026",
    );
    expect(label.querySelector(".tag")?.textContent).toBe("Approved · valid until 20 Apr 2027");
    expect(second!.disabled).toBe(true);
    expect(document.getElementById(second!.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Prescriptions stay valid for 6 months from their date.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Use this prescription" }));
    expect(onChosen).toHaveBeenCalledWith("000000000000000000000005");
  });
});
describe("accessibility and copy", () => {
  it("adds no live region of its own", async () => {
    const { container } = setup(rxOf([APPROVED, PENDING, EXPIRED, REJECTED], PAST));
    expect(
      container.querySelectorAll("output, [aria-live], [role=status], [role=alert]"),
    ).toHaveLength(0);
    await userEvent.click(screen.getByLabelText("Past order"));
    expect(
      container.querySelectorAll("output, [aria-live], [role=status], [role=alert]"),
    ).toHaveLength(0);
  });
  it("makes no banned claim", () => {
    setup(rxOf([APPROVED, PENDING, EXPIRED, REJECTED], PAST));
    expect(findClaims(text())).toEqual([]);
  });
});
