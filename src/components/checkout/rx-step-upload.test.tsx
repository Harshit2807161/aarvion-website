import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { APPROVED, EXPIRED } from "../../../tests/helpers/checkout-rx";
import { rxListItem } from "../../../tests/helpers/rx-list-item";
import { RX_PICK_ID } from "@/components/rx/rx-file-picker";
import type { RxUploadFormProps } from "@/components/rx/rx-upload-form";
import type { CheckoutRxOption } from "@/server/orders/checkout";
import { RxStep } from "./rx-step";

const announce = vi.hoisted(() => vi.fn());
vi.mock("@/components/feedback/live-region", () => ({ announce }));

const UPLOADED = rxListItem({ id: "ffffffffffffffffffffffff", patientName: "Meera Iyer" });
// R6's form has its own tests; here a stand-in that reports one upload.
function StubForm({ onUploaded, onCancel }: RxUploadFormProps) {
  return (
    <form id="rx-form">
      <button type="button" id={RX_PICK_ID}>
        stub pick
      </button>
      <button type="button" onClick={() => onUploaded(UPLOADED)}>
        stub send
      </button>
      <button type="button" onClick={onCancel}>
        stub cancel
      </button>
    </form>
  );
}
vi.mock("@/components/rx/load-rx-upload-form", () => ({
  loadRxUploadForm: () => Promise.resolve(StubForm),
}));

const LINES = [{ name: "Sacuwin 100" }];
/** The page's part: it owns the list, so an uploaded item joins `saved`. */
function Harness({
  saved: first,
  onChosen,
  onUploaded,
}: {
  saved: CheckoutRxOption[];
  onChosen(id: string): void;
  onUploaded(item: unknown): void;
}) {
  const [saved, setSaved] = useState(first);
  return (
    <RxStep
      rx={{ saved, past: [] }}
      rxLines={LINES}
      onChosen={onChosen}
      onUploaded={(item) => {
        onUploaded(item);
        setSaved((s) => [{ ...item, usable: true }, ...s]);
      }}
    />
  );
}
const radios = () =>
  within(screen.getByRole("group", { name: "Your saved prescriptions" })).getAllByRole(
    "radio",
  ) as HTMLInputElement[];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("upload new in the prescription step", () => {
  it("loads the upload form only once the mode is chosen, and offers no Use button there", async () => {
    render(<Harness saved={[APPROVED]} onChosen={vi.fn()} onUploaded={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "stub send" })).toBeNull();
    await userEvent.click(screen.getByLabelText("Upload new"));
    expect(await screen.findByRole("button", { name: "stub send" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use this prescription" })).toBeNull();
  });

  it("adds an uploaded item to Saved, checks it, says so, focuses it and tells the page", async () => {
    const onChosen = vi.fn();
    const onUploaded = vi.fn();
    render(<Harness saved={[APPROVED]} onChosen={onChosen} onUploaded={onUploaded} />);
    await userEvent.click(screen.getByLabelText("Upload new"));
    await userEvent.click(await screen.findByRole("button", { name: "stub send" }));
    expect(onUploaded).toHaveBeenCalledWith(UPLOADED);
    const list = radios();
    expect(list.map((r) => [r.value, r.checked])).toEqual([
      [UPLOADED.id, true],
      [APPROVED.id, false],
    ]);
    expect((screen.getByLabelText("Saved") as HTMLInputElement).checked).toBe(true);
    expect(announce).toHaveBeenCalledWith("Prescription for Meera Iyer sent for review.");
    await waitFor(() => expect(document.activeElement).toBe(list[0]));
    expect(onChosen).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Use this prescription" }));
    expect(onChosen).toHaveBeenCalledWith(UPLOADED.id);
  });

  it("Cancel goes back to Saved when there is a saved list", async () => {
    render(<Harness saved={[APPROVED]} onChosen={vi.fn()} onUploaded={vi.fn()} />);
    await userEvent.click(screen.getByLabelText("Upload new"));
    await userEvent.click(await screen.findByRole("button", { name: "stub cancel" }));
    expect((screen.getByLabelText("Saved") as HTMLInputElement).checked).toBe(true);
    // The pressed Cancel is gone: focus lands on the chosen saved prescription, not the body.
    await waitFor(() => expect(document.activeElement).toBe(radios()[0]));
    expect(radios()[0]!.checked).toBe(true);
  });

  it("Cancel with only unusable saved items focuses the Saved mode instead", async () => {
    render(<Harness saved={[EXPIRED]} onChosen={vi.fn()} onUploaded={vi.fn()} />);
    await userEvent.click(screen.getByLabelText("Upload new"));
    await userEvent.click(await screen.findByRole("button", { name: "stub cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Saved")));
  });

  it("Cancel with nothing saved gives a fresh form (the key changes) and keeps the panel", async () => {
    render(<Harness saved={[]} onChosen={vi.fn()} onUploaded={vi.fn()} />);
    const send = await screen.findByRole("button", { name: "stub send" });
    await userEvent.click(screen.getByRole("button", { name: "stub cancel" }));
    expect(await screen.findByRole("button", { name: "stub send" })).not.toBe(send);
    expect(document.querySelector("fieldset.seg")).toBeNull();
    // The fresh form takes focus on its first control, since the pressed Cancel went with the old one.
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "stub pick" })),
    );
  });

  it("drops the pending focus if the page does not add the upload, so a later list cannot steal it", async () => {
    const props = { rxLines: LINES, onChosen: vi.fn(), onUploaded: vi.fn() };
    const { rerender } = render(<RxStep rx={{ saved: [APPROVED], past: [] }} {...props} />);
    await userEvent.click(screen.getByLabelText("Upload new"));
    await userEvent.click(await screen.findByRole("button", { name: "stub send" }));
    const use = screen.getByRole("button", { name: "Use this prescription" });
    use.focus();
    const late: CheckoutRxOption = { ...UPLOADED, usable: true };
    rerender(<RxStep rx={{ saved: [late, APPROVED], past: [] }} {...props} />);
    expect(radios()).toHaveLength(2);
    expect(document.activeElement).toBe(use);
  });
});
