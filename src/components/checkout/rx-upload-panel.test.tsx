import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { rxListItem } from "../../../tests/helpers/rx-list-item";
import { LOGIN_EVENT } from "@/components/auth/account-pill";
import { RX_PICK_ID } from "@/components/rx/rx-file-picker";
import type { RxUploadFormProps } from "@/components/rx/rx-upload-form";
import { FORM_FIRST_ID, UploadPanel } from "./rx-upload-panel";

const UPLOADED = rxListItem({ id: "ffffffffffffffffffffffff", patientName: "Meera Iyer" });
// R6's form has its own tests; here a stand-in with the same props.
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
      <button type="button" id="rx-send">
        Send for review
      </button>
    </form>
  );
}
const loadForm = vi.hoisted(() => vi.fn());
vi.mock("@/components/rx/load-rx-upload-form", () => ({ loadRxUploadForm: loadForm }));
const dialogProps = vi.hoisted(() => vi.fn());
vi.mock("@/components/auth/load-login-dialog", () => ({
  loadLoginDialog: () =>
    Promise.resolve((p: { open: boolean }) => {
      dialogProps(p);
      return p.open ? <div role="dialog" aria-label="Sign in" /> : null;
    }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  loadForm.mockImplementation(() => Promise.resolve(StubForm));
});

describe("UploadPanel", () => {
  it("names R6's first control by its real id (the panel cannot import the lazy picker)", () => {
    expect(FORM_FIRST_ID).toBe(RX_PICK_ID);
  });

  it("does not take focus when the form loads the first time", async () => {
    render(<UploadPanel onUploaded={vi.fn()} onCancel={vi.fn()} />);
    await screen.findByRole("button", { name: "stub pick" });
    expect(document.activeElement).toBe(document.body);
  });

  it("loads R6's form and passes its two callbacks straight through", async () => {
    const onUploaded = vi.fn();
    const onCancel = vi.fn();
    render(<UploadPanel onUploaded={onUploaded} onCancel={onCancel} />);
    expect(screen.getByText("Loading the upload form…")).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: "stub send" }));
    await userEvent.click(screen.getByRole("button", { name: "stub cancel" }));
    expect(onUploaded).toHaveBeenCalledWith(UPLOADED);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(loadForm).toHaveBeenCalledTimes(1);
  });

  it("says so when the form cannot be loaded, focuses the note, and Try again loads it", async () => {
    loadForm.mockImplementationOnce(() => Promise.reject(new Error("chunk")));
    render(<UploadPanel onUploaded={vi.fn()} onCancel={vi.fn()} />);
    const note = await screen.findByText(/We couldn’t load the upload form/);
    await waitFor(() => expect(document.activeElement).toBe(note.closest("p")));
    let settle: (F: typeof StubForm) => void = () => {};
    loadForm.mockImplementationOnce(() => new Promise((r) => (settle = r)));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    // The pressed button is gone; focus goes to the loading line, not to the body.
    const loadingLine = screen.getByText("Loading the upload form…");
    await waitFor(() => expect(document.activeElement).toBe(loadingLine));
    act(() => settle(StubForm));
    // When the form arrives the loading line goes too: focus moves on to the form's first control.
    const pick = await screen.findByRole("button", { name: "stub pick" });
    await waitFor(() => expect(document.activeElement).toBe(pick));
    expect(screen.queryByText(/We couldn’t load the upload form/)).toBeNull();
  });

  it("opens the sign-in dialog when the form asks for it (this layout has no account pill)", async () => {
    // RxSignIn listens from a passive effect, which can run after the form is in the DOM. Wait for
    // the listener itself, so the event is never sent before anyone hears it (the old flake).
    const listen = vi.spyOn(window, "addEventListener");
    try {
      render(<UploadPanel onUploaded={vi.fn()} onCancel={vi.fn()} smsOffered={false} />);
      await screen.findByRole("button", { name: "stub send" });
      await waitFor(() => expect(listen).toHaveBeenCalledWith(LOGIN_EVENT, expect.any(Function)));
    } finally {
      listen.mockRestore();
    }
    expect(screen.queryByRole("dialog")).toBeNull();
    // The mocked dialog module resolves at once; an async act flushes that promise and the render.
    await act(async () => {
      window.dispatchEvent(new CustomEvent(LOGIN_EVENT, { detail: { returnFocusId: "rx-send" } }));
    });
    expect(screen.getByRole("dialog", { name: "Sign in" })).toBeInTheDocument();
    // Stays on the page after signing in (no `next`), and focus returns to Send on close.
    const props = dialogProps.mock.calls.at(-1)![0] as {
      next?: string;
      smsOffered?: boolean;
      returnFocusTo: { current: HTMLElement | null };
    };
    expect(props.next).toBeUndefined();
    expect(props.smsOffered).toBe(false);
    expect(props.returnFocusTo.current).toBe(document.getElementById("rx-send"));
  });

  it("answers no sign-in request once the panel is gone", async () => {
    const { unmount } = render(<UploadPanel onUploaded={vi.fn()} onCancel={vi.fn()} />);
    await screen.findByRole("button", { name: "stub send" });
    unmount();
    act(() => {
      window.dispatchEvent(new CustomEvent(LOGIN_EVENT, { detail: {} }));
    });
    expect(dialogProps).not.toHaveBeenCalled();
  });
});
