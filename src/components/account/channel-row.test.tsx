import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import { SIGNED_IN_EVENT } from "@/components/auth/events";
import { LOGIN_COPY } from "@/components/auth/login-copy";
import { fetchSessionState } from "@/components/auth/session-state";
import { LiveRegion } from "@/components/feedback/live-region";
import { Toaster } from "@/components/feedback/toast";
import type { ProfileView } from "@/server/account/profile";
import { sendChannelCode, verifyChannelCode } from "./account-api";
import { ACCOUNT_COPY as C } from "./account-copy";
import { ChannelRow } from "./channel-row";

const openLogin = vi.hoisted(() => vi.fn());
vi.mock("@/components/auth/account-pill", () => ({ openLogin }));
vi.mock("@/components/auth/session-state", () => ({ fetchSessionState: vi.fn() }));
vi.mock("./account-api", () => ({ sendChannelCode: vi.fn(), verifyChannelCode: vi.fn() }));
const session = vi.mocked(fetchSessionState);
const send = vi.mocked(sendChannelCode);
const verify = vi.mocked(verifyChannelCode);

const AT = "2026-11-01T00:00:00.000Z";
const PROFILE: ProfileView = {
  name: "Asha Rao",
  phone: { value: "+919876543210", verifiedAt: AT },
  email: null,
  google: false,
  consents: null,
};
const withEmail = (value: string): ProfileView => ({
  ...PROFILE,
  email: { value, verifiedAt: AT },
});
const withPhone = (digits: string): ProfileView => ({
  ...PROFILE,
  phone: { value: `+91${digits}`, verifiedAt: AT },
});

const onChanged = vi.fn();
const onSignedOut = vi.fn();
/** Holds the profile as ProfilePage does, so the row shows what onChanged was given. */
function Harness({ kind, userId = "aaa" }: { kind: "mobile" | "email"; userId?: string | null }) {
  const [profile, setProfile] = useState(PROFILE);
  const channel = kind === "mobile" ? profile.phone : profile.email;
  return (
    <>
      <ChannelRow
        kind={kind}
        value={channel?.value ?? null}
        userId={userId}
        onSignedOut={onSignedOut}
        onChanged={(p) => {
          onChanged(p);
          setProfile(p);
        }}
      />
    </>
  );
}
const live = () => document.getElementById("live")!;
const text = () => document.body.textContent!.replace(/\s+/g, " ");
const typeId = async (label: string, value: string) =>
  user.type(screen.getByLabelText(label), value);
const otp = () =>
  document.getElementById("ch-email-otp") ?? document.getElementById("ch-mobile-otp")!;

async function addEmail(email = "asha@example.com") {
  render(<Harness kind="email" />);
  await user.click(screen.getByRole("button", { name: "Add email" }));
  await typeId("Email address", email);
  await user.click(screen.getByRole("button", { name: "Send code" }));
  await screen.findByText(email);
}

// No per-key delay (docs/dev/testing.md): typing 6 digits would otherwise spend the default 5 s
// test timeout on idle waits when the whole suite runs on a loaded machine.
let user: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  user = userEvent.setup({ delay: null });
  vi.resetAllMocks();
  session.mockResolvedValue({ state: "in", name: "Asha", id: "aaa" });
  send.mockResolvedValue({ ok: true });
  // Apart from the rows, so a row's re-render never re-subscribes the page's one live region.
  render(
    <>
      <Toaster />
      <LiveRegion />
    </>,
  );
});
afterEach(() => vi.useRealTimers());

describe("ChannelRow: add an email", () => {
  it("sends, verifies, toasts, shows the value as Verified and puts focus on Change", async () => {
    verify.mockResolvedValue({ ok: true, change: "added", profile: withEmail("asha@example.com") });
    await addEmail();
    expect(send).toHaveBeenCalledWith("email", "asha@example.com");
    expect(screen.getByText("Code sent to")).toBeInTheDocument();
    await waitFor(() =>
      expect(live()).toHaveTextContent("We sent a 6-digit code to asha@example.com."),
    );
    await user.type(otp(), "123456");
    await waitFor(() => expect(verify).toHaveBeenCalledWith("email", "asha@example.com", "123456"));
    await waitFor(() => expect(live()).toHaveTextContent("Email added and verified"));
    expect(onChanged).toHaveBeenCalledWith(withEmail("asha@example.com"));
    const row = document.querySelector("[data-channel=email]") as HTMLElement;
    expect(row).toHaveTextContent("asha@example.com");
    expect(row).toHaveTextContent("Verified");
    const button = within(row).getByRole("button", { name: "Change" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(button);
  });

  it("has Add email with aria-expanded and aria-controls, and the right field attributes", async () => {
    render(<Harness kind="email" />);
    const open = screen.getByRole("button", { name: "Add email" });
    expect(open).toHaveAttribute("aria-expanded", "false");
    expect(open).toHaveAttribute("aria-controls", "ch-email");
    await user.click(open);
    expect(open).toHaveAttribute("aria-expanded", "true");
    const field = screen.getByLabelText("Email address");
    expect(field).toHaveAttribute("type", "email");
    expect(field).toHaveAttribute("autocomplete", "email");
    expect(document.activeElement).toBe(field);
  });

  it("validates before sending: empty and a typo send nothing", async () => {
    render(<Harness kind="email" />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(LOGIN_COPY.emailRequired);
    await typeId("Email address", "not-an-email");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(LOGIN_COPY.emailInvalid);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("ChannelRow: change the mobile", () => {
  it("shows +91, tel, tel-national, and sends the 10 digits normalised", async () => {
    render(<Harness kind="mobile" />);
    const open = screen.getByRole("button", { name: "Change mobile number" });
    expect(open).toHaveAttribute("aria-controls", "ch-mobile");
    expect(document.querySelector("[data-channel=mobile]")).toHaveTextContent("+91 98765 43210");
    await user.click(open);
    const field = screen.getByLabelText("New mobile number");
    expect(field).toHaveAttribute("type", "tel");
    expect(field).toHaveAttribute("autocomplete", "tel-national");
    expect(document.body).toHaveTextContent("+91");
    await user.type(field, "+91 91234 56780");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("mobile", "9123456780"));
    expect(await screen.findByText("+91 91234 56780")).toBeInTheDocument();
  });

  it("a change toast ends with the other-devices sentence", async () => {
    verify.mockResolvedValue({ ok: true, change: "changed", profile: withPhone("9123456780") });
    render(<Harness kind="mobile" />);
    await user.click(screen.getByRole("button", { name: "Change mobile number" }));
    await typeId("New mobile number", "9123456780");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await user.type(await screen.findByLabelText(/Code sent to/), "123456");
    await waitFor(() =>
      expect(live()).toHaveTextContent(
        "Mobile number changed and verified. We signed you out on other devices.",
      ),
    );
    expect(live().textContent).toBe(
      "Mobile number changed and verified. We signed you out on other devices.",
    );
    expect(document.querySelector("[data-channel=mobile]")).toHaveTextContent("+91 91234 56780");
  });

  it("a phone added (the account had none) says added, with no other-devices sentence", async () => {
    verify.mockResolvedValue({ ok: true, change: "added", profile: withPhone("9123456780") });
    render(
      <ChannelRow
        kind="mobile"
        value={null}
        userId="aaa"
        onSignedOut={onSignedOut}
        onChanged={onChanged}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Add mobile" }));
    await typeId("New mobile number", "9123456780");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await user.type(await screen.findByLabelText(/Code sent to/), "123456");
    await waitFor(() => expect(live()).toHaveTextContent("Mobile number added and verified"));
    expect(live().textContent).not.toContain("other devices");
  });

  it("a bad number sends nothing, and the same number says so", async () => {
    render(<Harness kind="mobile" />);
    await user.click(screen.getByRole("button", { name: "Change mobile number" }));
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Enter the new 10-digit mobile number.",
    );
    await typeId("New mobile number", "12345");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(LOGIN_COPY.mobileInvalid);
    expect(send).not.toHaveBeenCalled();
    send.mockResolvedValue({ ok: false, error: "unchanged" });
    await user.clear(screen.getByLabelText("New mobile number"));
    await typeId("New mobile number", "9876543210");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That’s already your number.");
  });
});

describe("ChannelRow: errors", () => {
  it("a wrong code: the alert text, OtpField invalid, focus in the field", async () => {
    verify.mockResolvedValue({ ok: false, error: "invalid_code" });
    await addEmail();
    await user.type(otp(), "111111");
    const msg = "That code doesn’t match. Check it and try again.";
    expect(await screen.findByText(msg)).toBeInTheDocument();
    expect(otp()).toHaveAttribute("aria-invalid", "true");
    await waitFor(() => expect(document.activeElement).toBe(otp()));
    await waitFor(() => expect(live()).toHaveTextContent(msg));
  });

  it("a short code says to enter all 6 digits and sends nothing", async () => {
    await addEmail();
    await user.type(otp(), "123");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByText(LOGIN_COPY.incomplete)).toBeInTheDocument();
    expect(verify).not.toHaveBeenCalled();
  });

  it("identifier_taken returns to the identifier step with the message on the field", async () => {
    verify.mockResolvedValue({ ok: false, error: "identifier_taken" });
    await addEmail();
    await user.type(otp(), "123456");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This email is linked to another Aarvion account.",
    );
    expect(screen.getByLabelText("Email address")).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByText("Code sent to")).toBeNull();
  });

  it("a mobile that is taken names a number", async () => {
    verify.mockResolvedValue({ ok: false, error: "identifier_taken" });
    render(<Harness kind="mobile" />);
    await user.click(screen.getByRole("button", { name: "Change mobile number" }));
    await typeId("New mobile number", "9123456780");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await user.type(await screen.findByLabelText(/Code sent to/), "123456");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This number is linked to another Aarvion account.",
    );
  });

  it("a 429 on send with 120 s says two minutes", async () => {
    send.mockResolvedValue({ ok: false, error: "rate_limited", retryAfterSec: 120 });
    render(<Harness kind="email" />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await typeId("Email address", "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Too many codes requested. Try again in 2 minutes.",
    );
  });

  it("too many wrong codes says when to ask again (R13), and locks the field", async () => {
    verify.mockResolvedValue({ ok: false, error: "too_many_attempts", retryAfterSec: 1500 });
    await addEmail();
    await user.type(otp(), "123456");
    expect(
      await screen.findByText(LOGIN_COPY.lockedWait("25 minutes"), {
        selector: ".auth-alert span",
      }),
    ).toBeInTheDocument();
    expect(otp()).toBeDisabled();
    // Verify on a locked field says why instead of doing nothing.
    await user.click(screen.getByRole("button", { name: "Verify" }));
    await waitFor(() => expect(live()).toHaveTextContent(LOGIN_COPY.lockedWait("25 minutes")));
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it("a verify 429 for the network says so, and a lost connection says so", async () => {
    verify.mockResolvedValueOnce({ ok: false, error: "rate_limited", retryAfterSec: 60 });
    await addEmail();
    await user.type(otp(), "123456");
    // The verify limit's own words (P7 carry): not "Too many codes requested".
    expect(
      await screen.findByText(LOGIN_COPY.verifyRateLimited("1 minute"), {
        selector: ".auth-alert span",
      }),
    ).toBeInTheDocument();
    await waitFor(() => expect(live()).toHaveTextContent(LOGIN_COPY.verifyRateLimited("1 minute")));
  });

  it("a lost connection on verify says so", async () => {
    verify.mockResolvedValueOnce({ ok: false, error: "network" });
    await addEmail();
    await user.type(otp(), "123456");
    expect(await screen.findByText(LOGIN_COPY.network)).toBeInTheDocument();
  });

  it("send errors: delivery failed, a lost connection", async () => {
    send.mockResolvedValueOnce({ ok: false, error: "delivery_failed" });
    render(<Harness kind="email" />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await typeId("Email address", "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(LOGIN_COPY.deliveryFailed("email"));
    send.mockResolvedValueOnce({ ok: false, error: "network" });
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(LOGIN_COPY.network));
  });

  it("a 401 calls onSignedOut", async () => {
    send.mockResolvedValue({ ok: false, error: "unauthenticated" });
    render(<Harness kind="email" />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await typeId("Email address", "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await waitFor(() => expect(onSignedOut).toHaveBeenCalledTimes(1));
  });
});

describe("ChannelRow: cancel and the live region", () => {
  it("Cancel collapses, aria-expanded false, focus on the button, and the typing is gone", async () => {
    render(<Harness kind="email" />);
    const open = screen.getByRole("button", { name: "Add email" });
    await user.click(open);
    await typeId("Email address", "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(open).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(open);
    expect(document.getElementById("ch-email")).toHaveAttribute("hidden");
    await user.click(open);
    expect(screen.getByLabelText("Email address")).toHaveValue("");
  });

  it("Escape collapses from the code step too and returns focus", async () => {
    await addEmail();
    await user.keyboard("{Escape}");
    const open = screen.getByRole("button", { name: "Add email" });
    expect(open).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(open);
  });

  it("a code sent again after 30 s: the countdown, then Send a new code", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    render(<Harness kind="email" />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await user.type(screen.getByLabelText("Email address"), "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await screen.findByText("Code sent to");
    expect(text()).toContain(`${LOGIN_COPY.resendIn} 0:30`);
    expect(screen.queryByRole("button", { name: LOGIN_COPY.resend })).toBeNull();
    await act(async () => void vi.advanceTimersByTime(30_500));
    await user.click(screen.getByRole("button", { name: LOGIN_COPY.resend }));
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("adds no live region of its own", async () => {
    verify.mockResolvedValue({ ok: true, change: "added", profile: withEmail("asha@example.com") });
    await addEmail();
    expect(document.querySelectorAll("[aria-live]")).toHaveLength(1);
    expect(document.querySelectorAll("[role=status], [role=log]")).toHaveLength(0);
    await user.type(otp(), "123456");
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(document.querySelectorAll("[aria-live]")).toHaveLength(1);
  });

  it("makes no claims", async () => {
    await addEmail();
    expect(findClaims(text())).toEqual([]);
  });
});

describe("ChannelRow: the session is too old to change a channel (reauth_required)", () => {
  async function toReauth() {
    send.mockResolvedValueOnce({ ok: false, error: "reauth_required" });
    render(<Harness kind="email" />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await typeId("Email address", "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await waitFor(() => expect(openLogin).toHaveBeenCalled());
  }

  it("opens the sign-in dialog back to /account, keeps what was typed, and explains", async () => {
    await toReauth();
    expect(openLogin).toHaveBeenCalledWith("/account", expect.anything());
    // A note under the field, not an error: the field is not invalid and nothing competes with the dialog.
    expect(screen.getByText(C.reauth)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("Email address")).not.toHaveAttribute("aria-invalid");
    expect(screen.getByLabelText("Email address")).toHaveValue("asha@example.com");
  });

  it("sends the code once the same user has signed in again", async () => {
    await toReauth();
    session.mockResolvedValue({ state: "in", name: "Asha", id: "aaa" });
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send).toHaveBeenLastCalledWith("email", "asha@example.com");
    expect(await screen.findByText("Code sent to")).toBeInTheDocument();
  });

  it("sends nothing when the page has no user id to compare with (fails closed)", async () => {
    send.mockResolvedValueOnce({ ok: false, error: "reauth_required" });
    render(<Harness kind="email" userId={null} />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await typeId("Email address", "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await waitFor(() => expect(openLogin).toHaveBeenCalled());
    session.mockResolvedValue({ state: "in", name: "Bo", id: "bbb" });
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    session.mockResolvedValue({ state: "in", name: "Asha" }); // no id either
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    await new Promise((r) => setTimeout(r, 50));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when the page knows its user but the session has no id", async () => {
    send.mockResolvedValueOnce({ ok: false, error: "reauth_required" });
    render(<Harness kind="email" userId="aaa" />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await typeId("Email address", "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await waitFor(() => expect(openLogin).toHaveBeenCalled());
    session.mockResolvedValue({ state: "in", name: "Asha" });
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    await new Promise((r) => setTimeout(r, 50));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when a different user signed in", async () => {
    await toReauth();
    session.mockResolvedValue({ state: "in", name: "Bo", id: "bbb" });
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    await new Promise((r) => setTimeout(r, 50));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("a code step that finds the session too old goes back to the identifier and signs in", async () => {
    verify.mockResolvedValue({ ok: false, error: "reauth_required" });
    await addEmail();
    await user.type(otp(), "123456");
    await waitFor(() => expect(openLogin).toHaveBeenCalledWith("/account", expect.anything()));
    expect(screen.getByLabelText("Email address")).toHaveValue("asha@example.com");
    expect(screen.getByText(C.reauth)).toBeInTheDocument();
  });
});

describe("ChannelRow: late results", () => {
  it("a send answered after the row unmounted says nothing", async () => {
    let done!: (r: Awaited<ReturnType<typeof sendChannelCode>>) => void;
    send.mockReturnValue(new Promise((r) => (done = r)));
    const { unmount } = render(<Harness kind="email" />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await typeId("Email address", "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    unmount();
    await act(async () => done({ ok: true }));
    await new Promise((r) => setTimeout(r, 120));
    expect(live()).toHaveTextContent("");
  });

  it("a verify that succeeds after the row unmounted changes nothing and says nothing", async () => {
    let done!: (r: Awaited<ReturnType<typeof verifyChannelCode>>) => void;
    verify.mockReturnValue(new Promise((r) => (done = r)));
    const { unmount } = render(<Harness kind="email" />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await typeId("Email address", "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await user.type(await screen.findByLabelText(/Code sent to/), "123456");
    await waitFor(() => expect(verify).toHaveBeenCalled());
    unmount();
    await act(async () =>
      done({ ok: true, change: "added", profile: withEmail("asha@example.com") }),
    );
    await new Promise((r) => setTimeout(r, 120));
    expect(onChanged).not.toHaveBeenCalled();
    // The page clears #live itself on sign-out; what this row must not add is the result.
    expect(live().textContent).not.toContain("verified");
    expect(document.querySelector(".toast")).toBeNull();
  });
});

describe("ChannelRow: waits the server names (Retry-After)", () => {
  const clock = () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  };
  const tick = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

  it("after a 429 on send, Send code does nothing until the wait has passed, and the message counts down", async () => {
    const user = clock();
    send.mockResolvedValueOnce({ ok: false, error: "rate_limited", retryAfterSec: 120 });
    render(<Harness kind="email" />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await user.type(screen.getByLabelText("Email address"), "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again in 2 minutes.");
    const button = screen.getByRole("button", { name: "Send code" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    await user.click(button);
    expect(send).toHaveBeenCalledTimes(1);
    await tick(70_000);
    expect(screen.getByRole("alert")).toHaveTextContent("Try again in 1 minute.");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(send).toHaveBeenCalledTimes(1);
    await tick(51_000);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Send code" })).not.toHaveAttribute("aria-disabled");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("a 429 on Send a new code replaces the button with the wait, then brings it back", async () => {
    const user = clock();
    render(<Harness kind="email" />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await user.type(screen.getByLabelText("Email address"), "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await screen.findByText("Code sent to");
    await tick(30_500);
    send.mockResolvedValueOnce({ ok: false, error: "rate_limited", retryAfterSec: 90 });
    await user.click(screen.getByRole("button", { name: LOGIN_COPY.resend }));
    expect(
      await screen.findByText(LOGIN_COPY.rateLimited("2 minutes"), {
        selector: ".auth-alert span",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: LOGIN_COPY.resend })).toBeNull();
    await tick(91_000);
    expect(screen.getByRole("button", { name: LOGIN_COPY.resend })).toBeInTheDocument();
  });

  it("a verify 429 pauses the auto-submit: a new complete code is not sent until the wait passes", async () => {
    const user = clock();
    verify.mockResolvedValueOnce({ ok: false, error: "rate_limited", retryAfterSec: 60 });
    render(<Harness kind="email" />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await user.type(screen.getByLabelText("Email address"), "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await screen.findByText("Code sent to");
    await user.type(otp(), "123456");
    expect(
      await screen.findByText(LOGIN_COPY.verifyRateLimited("1 minute"), {
        selector: ".auth-alert span",
      }),
    ).toBeInTheDocument();
    expect(verify).toHaveBeenCalledTimes(1);
    await user.clear(otp());
    await user.type(otp(), "654321");
    expect(verify).toHaveBeenCalledTimes(1);
    await tick(61_000);
    verify.mockResolvedValue({ ok: false, error: "invalid_code" });
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(verify).toHaveBeenCalledTimes(2);
  });
});

describe("ChannelRow: staff accounts (403 staff_account)", () => {
  it("send: its own message, not a connection error, and Send code does not try again", async () => {
    send.mockResolvedValue({ ok: false, error: "staff_account" });
    render(<Harness kind="email" />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await typeId("Email address", "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(C.staffAccount);
    expect(text()).not.toContain(LOGIN_COPY.network);
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("verify: back to the identifier step with the same message", async () => {
    verify.mockResolvedValue({ ok: false, error: "staff_account" });
    await addEmail();
    await user.type(otp(), "123456");
    expect(await screen.findByRole("alert")).toHaveTextContent(C.staffAccount);
    expect(screen.queryByText("Code sent to")).toBeNull();
  });
});

describe("ChannelRow: requests that outlive a Cancel", () => {
  it("a Cancel and a new Send while the first is pending: the first answer changes nothing", async () => {
    const answers: ((r: { ok: true }) => void)[] = [];
    send.mockImplementation(() => new Promise((r) => answers.push(r)));
    render(<Harness kind="email" />);
    const open = screen.getByRole("button", { name: "Add email" });
    await user.click(open);
    await typeId("Email address", "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(open);
    await typeId("Email address", "bo@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(send).toHaveBeenCalledTimes(2);
    await act(async () => answers[0]!({ ok: true }));
    expect(screen.queryByText("Code sent to")).toBeNull();
    await act(async () => answers[1]!({ ok: true }));
    expect(await screen.findByText("bo@example.com")).toBeInTheDocument();
  });

  it("a lost connection on verify puts focus back in the code field", async () => {
    verify.mockResolvedValue({ ok: false, error: "network" });
    await addEmail();
    await user.type(otp(), "123456");
    expect(await screen.findByText(LOGIN_COPY.network)).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(otp()));
  });
});

describe("ChannelRow: waits and focus (review minors)", () => {
  const clock = () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  };
  const tick = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
  async function toCodeStep(user: ReturnType<typeof userEvent.setup>) {
    render(<Harness kind="email" />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await user.type(screen.getByLabelText("Email address"), "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await screen.findByText("Code sent to");
  }

  it("too many wrong codes leaves focus on the message, not the page", async () => {
    verify.mockResolvedValue({ ok: false, error: "too_many_attempts", retryAfterSec: 1500 });
    await addEmail();
    await user.type(otp(), "123456");
    const msg = await screen.findByText(LOGIN_COPY.lockedWait("25 minutes"), {
      selector: ".auth-alert span",
    });
    await waitFor(() => expect(document.activeElement).toBe(msg.closest(".auth-alert")));
  });

  it("a 429 on Send a new code leaves focus on the message", async () => {
    const user = clock();
    await toCodeStep(user);
    await tick(30_500);
    send.mockResolvedValueOnce({ ok: false, error: "rate_limited", retryAfterSec: 90 });
    await user.click(screen.getByRole("button", { name: LOGIN_COPY.resend }));
    const msg = await screen.findByText(LOGIN_COPY.rateLimited("2 minutes"), {
      selector: ".auth-alert span",
    });
    await waitFor(() => expect(document.activeElement).toBe(msg.closest(".auth-alert")));
  });

  it("a verify 429 does not hide Send a new code (separate server limits)", async () => {
    const user = clock();
    verify.mockResolvedValueOnce({ ok: false, error: "rate_limited", retryAfterSec: 300 });
    await toCodeStep(user);
    await user.type(otp(), "123456");
    await screen.findByText(LOGIN_COPY.verifyRateLimited("5 minutes"), {
      selector: ".auth-alert span",
    });
    await tick(30_500);
    expect(screen.getByRole("button", { name: LOGIN_COPY.resend })).toBeInTheDocument();
  });

  it("a later verify wait does not replace an earlier, longer send wait", async () => {
    const user = clock();
    await toCodeStep(user);
    await tick(30_500);
    send.mockResolvedValueOnce({ ok: false, error: "rate_limited", retryAfterSec: 3600 });
    await user.click(screen.getByRole("button", { name: LOGIN_COPY.resend }));
    await screen.findByText(LOGIN_COPY.rateLimited("1 hour"), { selector: ".auth-alert span" });
    verify.mockResolvedValueOnce({ ok: false, error: "rate_limited", retryAfterSec: 60 });
    await user.type(otp(), "123456");
    await waitFor(() => expect(verify).toHaveBeenCalledTimes(1));
    await tick(120_000); // the verify wait is over; the send wait (an hour) is not
    expect(screen.queryByRole("button", { name: LOGIN_COPY.resend })).toBeNull();
    expect(screen.getByText(/Try again in (59|60) minutes?|1 hour/)).toBeInTheDocument();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("Cancel keeps a wait: reopening and sending before it passes sends nothing", async () => {
    const user = clock();
    send.mockResolvedValueOnce({ ok: false, error: "rate_limited", retryAfterSec: 120 });
    render(<Harness kind="email" />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await user.type(screen.getByLabelText("Email address"), "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await screen.findByRole("alert");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await user.type(screen.getByLabelText("Email address"), "asha@example.com");
    expect(screen.getByRole("alert")).toHaveTextContent("Try again in 2 minutes.");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("the reauth note goes once the code is sent, and does not come back on the identifier step", async () => {
    send.mockResolvedValueOnce({ ok: false, error: "reauth_required" });
    verify.mockResolvedValue({ ok: false, error: "identifier_taken" });
    render(<Harness kind="email" />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await typeId("Email address", "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await screen.findByText(C.reauth);
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    await screen.findByText("Code sent to");
    expect(screen.queryByText(C.reauth)).toBeNull();
    await user.type(otp(), "123456");
    expect(await screen.findByRole("alert")).toHaveTextContent("linked to another Aarvion account");
    expect(screen.queryByText(C.reauth)).toBeNull();
  });

  it("stops its one-second timer once a wait has ended on the identifier step", async () => {
    const user = clock();
    send.mockResolvedValueOnce({ ok: false, error: "rate_limited", retryAfterSec: 5 });
    render(<Harness kind="email" />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await user.type(screen.getByLabelText("Email address"), "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await screen.findByRole("alert");
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await tick(6_000);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a new code does not lift the wrong-code lock: Send code stays blocked, with the reason", async () => {
    const user = clock();
    verify.mockResolvedValueOnce({ ok: false, error: "too_many_attempts", retryAfterSec: 3600 });
    await toCodeStep(user);
    await user.type(otp(), "123456");
    await screen.findByText(LOGIN_COPY.lockedWait("1 hour"), { selector: ".auth-alert span" });
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await user.type(screen.getByLabelText("Email address"), "asha@example.com");
    expect(screen.getByRole("alert")).toHaveTextContent(LOGIN_COPY.lockedWait("1 hour"));
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(send).toHaveBeenCalledTimes(1); // only the first, before the lock
  });

  it("when focus moves to the message it is not also announced (one spoken read)", async () => {
    verify.mockResolvedValue({ ok: false, error: "too_many_attempts", retryAfterSec: 1500 });
    await addEmail();
    await waitFor(() => expect(live().textContent).toContain("6-digit"));
    await user.type(otp(), "123456");
    const msg = await screen.findByText(LOGIN_COPY.lockedWait("25 minutes"), {
      selector: ".auth-alert span",
    });
    await waitFor(() => expect(document.activeElement).toBe(msg.closest(".auth-alert")));
    await new Promise((r) => setTimeout(r, 120));
    expect(live().textContent).not.toContain("wrong codes");
  });
});

describe("ChannelRow: waits per address and the newer wait (P12 carries: P7 N9, N11)", () => {
  const clock = () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  };
  const tick = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

  it("a send wait holds back the address it was named for, not another one", async () => {
    const user = clock();
    send.mockResolvedValueOnce({ ok: false, error: "rate_limited", retryAfterSec: 120 });
    render(<Harness kind="email" />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    const field = screen.getByLabelText("Email address");
    await user.type(field, "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again in 2 minutes.");
    await user.clear(field);
    await user.type(field, "asha.rao@example.com");
    expect(screen.queryByRole("alert")).toBeNull();
    const button = screen.getByRole("button", { name: "Send code" });
    expect(button).not.toHaveAttribute("aria-disabled");
    await user.click(button);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith("email", "asha.rao@example.com");
    expect(await screen.findByText("asha.rao@example.com")).toBeInTheDocument();
  });

  it("a send 429 during a verify wait shows and speaks the newer send wait", async () => {
    const user = clock();
    verify.mockResolvedValueOnce({ ok: false, error: "rate_limited", retryAfterSec: 300 });
    render(<Harness kind="email" />);
    await user.click(screen.getByRole("button", { name: "Add email" }));
    await user.type(screen.getByLabelText("Email address"), "asha@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await screen.findByText("Code sent to");
    await user.type(otp(), "123456");
    await screen.findByText(LOGIN_COPY.verifyRateLimited("5 minutes"), {
      selector: ".auth-alert span",
    });
    await tick(30_500);
    send.mockResolvedValueOnce({ ok: false, error: "rate_limited", retryAfterSec: 90 });
    await user.click(screen.getByRole("button", { name: LOGIN_COPY.resend }));
    const msg = await screen.findByText(LOGIN_COPY.rateLimited("2 minutes"), {
      selector: ".auth-alert span",
    });
    await waitFor(() => expect(document.activeElement).toBe(msg.closest(".auth-alert")));
  });
});

describe("ChannelRow: the Verified tag (P12 visual check)", () => {
  it("draws the prototype's dot, hidden from screen readers", () => {
    render(<Harness kind="mobile" />);
    const tag = screen.getByText(C.verified);
    expect(tag).toHaveClass("tag", "tag--ok");
    expect(tag.querySelector('.tag-dot[aria-hidden="true"]')).not.toBeNull();
  });
});
