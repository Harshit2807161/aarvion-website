import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import { SIGNED_IN_EVENT } from "@/components/auth/events";
import { fetchSessionState } from "@/components/auth/session-state";
import { LiveRegion } from "@/components/feedback/live-region";
import { Toaster, toast } from "@/components/feedback/toast";
import { LOGIN_COPY } from "@/components/auth/login-copy";
import type { ProfileView } from "@/server/account/profile";
import { fetchProfile, saveName, sendChannelCode, verifyChannelCode } from "./account-api";
import { ACCOUNT_COPY as C } from "./account-copy";
import { ProfilePage } from "./profile-page";

const openLogin = vi.hoisted(() => vi.fn());
vi.mock("@/components/auth/account-pill", () => ({ openLogin }));
vi.mock("@/components/auth/session-state", () => ({ fetchSessionState: vi.fn() }));
vi.mock("./account-api", () => ({
  fetchProfile: vi.fn(),
  saveName: vi.fn(),
  sendChannelCode: vi.fn(),
  verifyChannelCode: vi.fn(),
}));
const session = vi.mocked(fetchSessionState);
const get = vi.mocked(fetchProfile);
const save = vi.mocked(saveName);
const send = vi.mocked(sendChannelCode);
const verify = vi.mocked(verifyChannelCode);

const PROFILE: ProfileView = {
  name: "Asha Rao",
  phone: { value: "+919876543210", verifiedAt: "2026-11-01T00:00:00.000Z" },
  email: null,
  google: false,
  consents: null,
};
const IN = { state: "in", name: "Asha", id: "aaa" } as const;
const text = () => document.body.textContent!.replace(/\s+/g, " ");
const field = () => screen.getByRole("textbox", { name: "Full name" });
const live = () => document.getElementById("live")!;
/** Effects flushed first, so the watch's listener is attached before the event (docs/dev/testing.md). */
const wake = async () => {
  await act(async () => {});
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
};
const signedIn = (profile: ProfileView = PROFILE) => {
  session.mockResolvedValue(IN);
  get.mockResolvedValue({ ok: true, profile });
};
async function renderLoaded(profile?: ProfileView) {
  signedIn(profile);
  render(
    <>
      <ProfilePage />
      <LiveRegion />
    </>,
  );
  await screen.findByRole("heading", { name: "Profile" });
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("ProfilePage loading", () => {
  it("is busy while it asks, and never asks for the profile when signed out", async () => {
    session.mockResolvedValue({ state: "out" });
    const { container } = render(<ProfilePage />);
    expect(container.querySelector("[aria-busy=true]")).toHaveTextContent(C.loading);
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    expect(get).not.toHaveBeenCalled();
    const link = screen.getByRole("link", { name: C.signIn });
    expect(link.getAttribute("href")).toBe("/login?next=%2Faccount");
    await userEvent.click(link);
    expect(openLogin).toHaveBeenCalledWith("/account", expect.anything());
  });

  it("a 401 from the profile shows the sign-in panel, and a sign-in reads it again", async () => {
    session.mockResolvedValue(IN);
    get.mockResolvedValueOnce({ ok: false, error: "unauthenticated" });
    render(<ProfilePage />);
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    get.mockResolvedValue({ ok: true, profile: PROFILE });
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    expect(await screen.findByRole("heading", { name: "Profile" })).toBeInTheDocument();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Profile" })),
    );
  });

  it("a failed read says so and Try again reads the session and the profile once more", async () => {
    session.mockResolvedValue({ state: "unknown" });
    render(<ProfilePage />);
    expect(await screen.findByText(C.failed)).toBeInTheDocument();
    expect(get).not.toHaveBeenCalled();
    signedIn();
    await userEvent.click(screen.getByRole("button", { name: C.retry }));
    expect(await screen.findByRole("heading", { name: "Profile" })).toBeInTheDocument();
  });

  it("a failed profile read (a 5xx) is the same note", async () => {
    session.mockResolvedValue(IN);
    get.mockResolvedValue({ ok: false, error: "network" });
    render(<ProfilePage />);
    expect(await screen.findByText(C.failed)).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("ProfilePage", () => {
  it("shows the name, the verified mobile as +91 98765 43210, and an email not added yet", async () => {
    await renderLoaded();
    expect(screen.getByRole("heading", { name: "Profile" })).toBeInTheDocument();
    expect(text()).toContain("Your name and how we reach you.");
    expect(field()).toHaveValue("Asha Rao");
    expect(field()).toHaveAttribute("autocomplete", "name");
    const panel = screen.getByRole("region", { name: "Sign-in and updates" });
    const mobile = within(panel).getByText("Mobile").closest(".row") as HTMLElement;
    expect(mobile).toHaveTextContent("+91 98765 43210");
    expect(mobile).toHaveTextContent("Verified");
    const email = within(panel).getByText("Email").closest(".row") as HTMLElement;
    expect(email).toHaveTextContent("Not added yet");
    expect(email).not.toHaveTextContent("Verified");
    expect(panel).toHaveTextContent(
      "You can sign in with either one. Each changes only after we verify it with a code.",
    );
  });

  it("shows a verified email, and an email-only account has no mobile yet", async () => {
    await renderLoaded({
      ...PROFILE,
      phone: null,
      email: { value: "asha@example.com", verifiedAt: "2026-11-01T00:00:00.000Z" },
    });
    const panel = screen.getByRole("region", { name: "Sign-in and updates" });
    expect(within(panel).getByText("Email").closest(".row")).toHaveTextContent("asha@example.com");
    expect(within(panel).getByText("Mobile").closest(".row")).toHaveTextContent("Not added yet");
    expect(text()).not.toContain("+91");
  });

  it("an account with no name yet starts empty, and Save asks for it", async () => {
    await renderLoaded({ ...PROFILE, name: null });
    expect(field()).toHaveValue("");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter your full name.");
    expect(save).not.toHaveBeenCalled();
  });

  it("limits the name to the server's 80 characters, so too long never reads as too short", async () => {
    await renderLoaded();
    expect(field()).toHaveAttribute("maxlength", "80");
  });

  it("an empty name shows the field error and sends nothing", async () => {
    await renderLoaded();
    await userEvent.clear(field());
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter your full name.");
    expect(field()).toHaveAttribute("aria-invalid", "true");
    expect(save).not.toHaveBeenCalled();
    // Typing clears it.
    await userEvent.type(field(), "A");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("saves the trimmed name, speaks the toast in #live, and keeps focus on the button", async () => {
    await renderLoaded();
    save.mockResolvedValue({ ok: true, profile: { ...PROFILE, name: "Asha Rao" } });
    await userEvent.clear(field());
    await userEvent.type(field(), "  Asha Rao ");
    const button = screen.getByRole("button", { name: "Save changes" });
    await userEvent.click(button);
    expect(save).toHaveBeenCalledWith("Asha Rao");
    await waitFor(() => expect(live()).toHaveTextContent("Profile saved"));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Save changes" }));
    expect(field()).toHaveValue("Asha Rao");
    expect(live().parentElement!.querySelectorAll("[aria-live]").length).toBeLessThanOrEqual(1);
  });

  it("a 400 from the server says the name needs at least 2 letters", async () => {
    await renderLoaded();
    save.mockResolvedValue({ ok: false, error: "invalid_request" });
    await userEvent.clear(field());
    await userEvent.type(field(), "12");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Enter your full name, at least 2 letters.",
    );
  });

  it("a rate limit and a lost connection say so on the field and keep the name typed", async () => {
    await renderLoaded();
    save.mockResolvedValueOnce({ ok: false, error: "rate_limited", retryAfterSec: 120 });
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(C.saveRateLimited("2 minutes"));
    save.mockResolvedValueOnce({ ok: false, error: "network" });
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(LOGIN_COPY.network));
    expect(field()).toHaveValue("Asha Rao");
  });

  it("a 401 while saving replaces the page with the sign-in panel", async () => {
    await renderLoaded();
    save.mockResolvedValue({ ok: false, error: "unauthenticated" });
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    expect(text()).not.toContain("98765");
  });

  it("does not send twice while a save is in flight", async () => {
    await renderLoaded();
    let done!: (r: Awaited<ReturnType<typeof saveName>>) => void;
    save.mockReturnValue(new Promise((r) => (done = r)));
    const button = screen.getByRole("button", { name: "Save changes" });
    await userEvent.click(button);
    await userEvent.click(button);
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => done({ ok: true, profile: PROFILE }));
  });
});

describe("ProfilePage when the session changes elsewhere", () => {
  it("drops the profile for the sign-in panel, with no phone left in the DOM or in #live", async () => {
    await renderLoaded();
    save.mockResolvedValue({ ok: true, profile: PROFILE });
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(live()).toHaveTextContent("Profile saved"));
    session.mockResolvedValue({ state: "out" });
    await wake();
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    expect(text()).not.toContain("98765");
    expect(text()).not.toContain("Asha");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(live()).toHaveTextContent("");
  });

  it("a save that lands after the watch signed the page out brings nothing back and says nothing", async () => {
    await renderLoaded();
    let done!: (r: Awaited<ReturnType<typeof saveName>>) => void;
    save.mockReturnValue(new Promise((r) => (done = r)));
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(save).toHaveBeenCalledTimes(1);
    session.mockResolvedValue({ state: "out" });
    await wake();
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    await act(async () => done({ ok: true, profile: PROFILE }));
    await new Promise((r) => setTimeout(r, 120)); // past announce()'s 50 ms delay
    expect(screen.getByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(text()).not.toContain("98765");
    expect(text()).not.toContain("Asha");
    expect(live()).toHaveTextContent("");
  });

  it("a save for a user the page no longer shows is dropped", async () => {
    await renderLoaded();
    let done!: (r: Awaited<ReturnType<typeof saveName>>) => void;
    save.mockReturnValue(new Promise((r) => (done = r)));
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    session.mockResolvedValue({ state: "in", name: "Bo", id: "bbb" });
    await wake();
    await screen.findByRole("heading", { name: C.signedOutTitle });
    get.mockResolvedValue({ ok: true, profile: { ...PROFILE, name: "Bo Lee", phone: null } });
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    expect(await screen.findByRole("textbox", { name: "Full name" })).toHaveValue("Bo Lee");
    await act(async () => done({ ok: true, profile: PROFILE })); // Asha's late answer
    await new Promise((r) => setTimeout(r, 120));
    expect(field()).toHaveValue("Bo Lee");
    expect(text()).not.toContain("98765");
    expect(live()).toHaveTextContent("");
  });

  it("does the same when someone else signed in, and nothing for the same user", async () => {
    await renderLoaded();
    session.mockResolvedValue({ state: "in", name: "Asha", id: "aaa" });
    await wake();
    expect(field()).toBeInTheDocument();
    session.mockResolvedValue({ state: "in", name: "Bo", id: "bbb" });
    await wake();
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    expect(text()).not.toContain("98765");
  });
});

describe("ProfilePage channels", () => {
  const AT = "2026-11-01T00:00:00.000Z";
  const open = async () => {
    await renderLoaded();
    await userEvent.click(screen.getByRole("button", { name: "Add email" }));
    await userEvent.type(screen.getByLabelText("Email address"), "asha@example.com");
    send.mockResolvedValue({ ok: true });
    await userEvent.click(screen.getByRole("button", { name: "Send code" }));
    return screen.findByLabelText(/Code sent to/);
  };

  it("a verified change replaces the row's value", async () => {
    const field = await open();
    verify.mockResolvedValue({
      ok: true,
      change: "added",
      profile: { ...PROFILE, email: { value: "asha@example.com", verifiedAt: AT } },
    });
    await userEvent.type(field, "123456");
    await waitFor(() =>
      expect(document.querySelector("[data-channel=email]")).toHaveTextContent("asha@example.com"),
    );
    expect(document.querySelector("[data-channel=email]")).toHaveTextContent("Verified");
  });

  it("a session that ended elsewhere drops the open form, the typed address and the code", async () => {
    await open();
    session.mockResolvedValue({ state: "out" });
    await wake();
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    expect(text()).not.toContain("asha@example.com");
    expect(text()).not.toContain("98765");
    expect(live()).toHaveTextContent("");
  });

  it("a verify that lands after the sign-out brings nothing back", async () => {
    const field = await open();
    let done!: (r: Awaited<ReturnType<typeof verifyChannelCode>>) => void;
    verify.mockReturnValue(new Promise((r) => (done = r)));
    await userEvent.type(field, "123456");
    await waitFor(() => expect(verify).toHaveBeenCalled());
    session.mockResolvedValue({ state: "out" });
    await wake();
    await screen.findByRole("heading", { name: C.signedOutTitle });
    await act(async () =>
      done({
        ok: true,
        change: "added",
        profile: { ...PROFILE, email: { value: "asha@example.com", verifiedAt: AT } },
      }),
    );
    await new Promise((r) => setTimeout(r, 120));
    expect(text()).not.toContain("asha@example.com");
    expect(text()).not.toContain("98765");
    expect(live()).toHaveTextContent("");
  });

  it("a 401 from a channel call shows the sign-in panel", async () => {
    await renderLoaded();
    await userEvent.click(screen.getByRole("button", { name: "Add email" }));
    await userEvent.type(screen.getByLabelText("Email address"), "asha@example.com");
    send.mockResolvedValue({ ok: false, error: "unauthenticated" });
    await userEvent.click(screen.getByRole("button", { name: "Send code" }));
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
  });
});

describe("ProfilePage channels: who and which row", () => {
  it("a session without a user id is a failure: no profile is asked for or shown", async () => {
    session.mockResolvedValue({ state: "in", name: "Asha" });
    render(<ProfilePage />);
    expect(await screen.findByText(C.failed)).toBeInTheDocument();
    expect(get).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Add email" })).toBeNull();
  });

  it("opening one row collapses the other, and closing one leaves the other open", async () => {
    await renderLoaded();
    const email = screen.getByRole("button", { name: "Add email" });
    const mobile = screen.getByRole("button", { name: "Change mobile number" });
    await userEvent.click(email);
    await userEvent.type(screen.getByLabelText("Email address"), "asha@example.com");
    await userEvent.click(mobile);
    expect(mobile).toHaveAttribute("aria-expanded", "true");
    expect(email).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(screen.getByLabelText("New mobile number"));
    await userEvent.click(email);
    expect(screen.getByLabelText("Email address")).toHaveValue("");
    expect(mobile).toHaveAttribute("aria-expanded", "false");
    expect(email).toHaveAttribute("aria-expanded", "true");
  });

  it("another user signing in in this tab replaces the page and clears what #live said", async () => {
    await renderLoaded();
    await userEvent.click(screen.getByRole("button", { name: "Add email" }));
    await userEvent.type(screen.getByLabelText("Email address"), "asha@example.com");
    send.mockResolvedValue({ ok: true });
    await userEvent.click(screen.getByRole("button", { name: "Send code" }));
    await waitFor(() => expect(live()).toHaveTextContent("asha@example.com"));
    session.mockResolvedValue({ state: "in", name: "Bo", id: "bbb" });
    get.mockResolvedValue({
      ok: true,
      profile: { ...PROFILE, name: "Bo Lee", phone: null },
    });
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    expect(await screen.findByRole("textbox", { name: "Full name" })).toHaveValue("Bo Lee");
    expect(live()).toHaveTextContent("");
    expect(text()).not.toContain("asha@example.com");
    expect(screen.queryByText(/Code sent to/)).toBeNull();
  });
});

describe("ProfilePage and the toast", () => {
  it("a toast (for example New code sent to <value>) does not outlive a sign-out or a user switch", async () => {
    signedIn();
    render(
      <>
        <ProfilePage />
        <Toaster />
        <LiveRegion />
      </>,
    );
    await screen.findByRole("heading", { name: "Profile" });
    act(() => toast("New code sent to asha@example.com"));
    expect(document.querySelector(".toast")).not.toBeNull();
    session.mockResolvedValue({ state: "out" });
    await wake();
    await screen.findByRole("heading", { name: C.signedOutTitle });
    await waitFor(() => expect(document.querySelector(".toast")).toBeNull());
  });

  it("nor a user switch in the same tab", async () => {
    signedIn();
    render(
      <>
        <ProfilePage />
        <Toaster />
        <LiveRegion />
      </>,
    );
    await screen.findByRole("heading", { name: "Profile" });
    act(() => toast("New code sent to asha@example.com"));
    session.mockResolvedValue({ state: "in", name: "Bo", id: "bbb" });
    get.mockResolvedValue({ ok: true, profile: { ...PROFILE, name: "Bo Lee", phone: null } });
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    await screen.findByDisplayValue("Bo Lee");
    await waitFor(() => expect(document.querySelector(".toast")).toBeNull());
  });
});

describe("ProfilePage copy", () => {
  it("makes no health or efficacy claims", async () => {
    await renderLoaded();
    expect(findClaims(text())).toEqual([]);
    expect(
      findClaims(
        Object.values(C)
          .map((v) => (typeof v === "function" ? v("2 minutes", "2 minutes") : v))
          .join(" "),
      ),
    ).toEqual([]);
  });
});

describe("ProfilePage failures (P12 M2, P6 m3)", () => {
  it("a failure is spoken, and Try again puts focus on the result, not the page", async () => {
    session.mockResolvedValue({ state: "unknown" });
    render(
      <>
        <ProfilePage />
        <LiveRegion />
      </>,
    );
    await screen.findByText(C.failed);
    await waitFor(() => expect(live()).toHaveTextContent(C.failed));
    await userEvent.click(screen.getByRole("button", { name: C.retry }));
    await waitFor(() => expect(screen.getByText(C.failed).closest("p")).toHaveFocus());
    signedIn();
    await userEvent.click(screen.getByRole("button", { name: C.retry }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Profile" })).toHaveFocus());
  });
});

describe("ProfilePage: focus after a 401 on Save (P6 m3)", () => {
  it("a 401 from a channel action lands on Sign in too", async () => {
    await renderLoaded();
    await userEvent.click(screen.getByRole("button", { name: "Add email" }));
    await userEvent.type(screen.getByLabelText("Email address"), "asha@example.com");
    send.mockResolvedValue({ ok: false, error: "unauthenticated" });
    await userEvent.click(screen.getByRole("button", { name: "Send code" }));
    await waitFor(() => expect(screen.getByRole("link", { name: C.signIn })).toHaveFocus());
  });

  it("the watch noticing a sign-out on a wake moves no focus", async () => {
    await renderLoaded();
    session.mockResolvedValue({ state: "out" });
    await wake();
    await screen.findByRole("heading", { name: C.signedOutTitle });
    await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
    expect(screen.getByRole("link", { name: C.signIn })).not.toHaveFocus();
  });

  it("lands on the panel's Sign in, not the page", async () => {
    await renderLoaded();
    save.mockResolvedValue({ ok: false, error: "unauthenticated" });
    await userEvent.click(screen.getByRole("button", { name: C.saveChanges }));
    await waitFor(() => expect(screen.getByRole("link", { name: C.signIn })).toHaveFocus());
  });
});

describe("ProfilePage with SMS off", () => {
  const email = { value: "a@b.in", verifiedAt: "" };
  it.each([
    ["an email account", { ...PROFILE, phone: null, email }, C.channelsNoteEmail],
    ["an account with a mobile and an email", { ...PROFILE, email }, C.channelsNoteEmail],
    ["a mobile-only account, which must add an email", PROFILE, C.channelsNoteAddEmail],
  ])(
    "shows the email row alone for %s: no phone to add, change or sign in with",
    async (_n, p, note) => {
      signedIn(p);
      render(<ProfilePage smsOffered={false} />);
      await screen.findByRole("heading", { name: "Profile" });
      const panel = screen.getByRole("region", { name: C.channelsTitle });
      expect(within(panel).getByText(C.email)).toBeInTheDocument();
      expect(within(panel).getByText(note)).toBeInTheDocument();
      expect(panel.textContent).not.toMatch(/mobile|number|98765|either/i);
      if (note === C.channelsNoteAddEmail) expect(panel.textContent).not.toContain("You sign in");
    },
  );

  it("a failed email code does not suggest the mobile number", async () => {
    signedIn({ ...PROFILE, phone: null });
    send.mockResolvedValue({ ok: false, error: "delivery_failed" });
    render(<ProfilePage smsOffered={false} />);
    await userEvent.click(await screen.findByRole("button", { name: C.addEmail }));
    await userEvent.type(screen.getByLabelText(LOGIN_COPY.emailLabel), "a@b.in");
    await userEvent.click(screen.getByRole("button", { name: LOGIN_COPY.send }));
    expect(await screen.findByRole("alert")).toHaveTextContent(LOGIN_COPY.deliveryFailedEmailOnly);
  });
});
