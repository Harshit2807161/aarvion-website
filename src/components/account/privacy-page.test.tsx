import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import { fetchSessionState } from "@/components/auth/session-state";
import { LiveRegion } from "@/components/feedback/live-region";
import { Toaster } from "@/components/feedback/toast";
import type { ProfileView } from "@/server/account/profile";
import { fetchProfile, setMarketing } from "./account-api";
import { ACCOUNT_COPY as C } from "./account-copy";
import { PrivacyPage } from "./privacy-page";

const openLogin = vi.hoisted(() => vi.fn());
vi.mock("@/components/auth/account-pill", () => ({ openLogin }));
vi.mock("@/components/auth/session-state", () => ({ fetchSessionState: vi.fn() }));
vi.mock("./account-api", () => ({ fetchProfile: vi.fn(), setMarketing: vi.fn() }));
const session = vi.mocked(fetchSessionState);
const getProfile = vi.mocked(fetchProfile);
const mark = vi.mocked(setMarketing);

const PROFILE: ProfileView = {
  name: "Asha Rao",
  phone: { value: "+919876543210", verifiedAt: "2026-11-01T00:00:00.000Z" },
  email: null,
  consents: {
    termsVersion: "2026-11",
    termsAt: "2026-11-02T10:00:00.000Z",
    adultAt: "2026-11-02T10:00:00.000Z",
    marketing: { optedIn: false, at: "2026-11-02T10:00:00.000Z" },
  },
};
const IN = { state: "in", name: "Asha", id: "aaa" } as const;
const text = () => document.body.textContent!.replace(/\s+/g, " ");
const live = () => document.getElementById("live")!;
const wake = () => act(async () => void document.dispatchEvent(new Event("visibilitychange")));
const switchEl = () => screen.getByRole("switch", { name: C.newsLabel });

function signedIn(profile: ProfileView = PROFILE) {
  session.mockResolvedValue(IN);
  getProfile.mockResolvedValue({ ok: true, profile });
}
async function renderLoaded(profile?: ProfileView) {
  signedIn(profile);
  const view = render(
    <>
      <PrivacyPage />
      <LiveRegion />
      <Toaster />
    </>,
  );
  await screen.findByRole("heading", { name: "Privacy" });
  return view;
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("PrivacyPage: loading", () => {
  it("never asks for the profile when signed out", async () => {
    session.mockResolvedValue({ state: "out" });
    render(<PrivacyPage />);
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    expect(getProfile).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: C.signIn }).getAttribute("href")).toBe(
      "/login?next=%2Faccount%2Fprivacy",
    );
  });

  it("a 401 from the profile shows the sign-in panel", async () => {
    session.mockResolvedValue(IN);
    getProfile.mockResolvedValue({ ok: false, error: "unauthenticated" });
    render(<PrivacyPage />);
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
  });

  it("a failed read says so, and Try again reads once more", async () => {
    session.mockResolvedValue(IN);
    getProfile.mockResolvedValue({ ok: false, error: "network" });
    render(<PrivacyPage />);
    expect(await screen.findByText(C.failed)).toBeInTheDocument();
    getProfile.mockResolvedValue({ ok: true, profile: PROFILE });
    await userEvent.click(screen.getByRole("button", { name: C.retry }));
    expect(await screen.findByRole("heading", { name: "Privacy" })).toBeInTheDocument();
  });

  it("shows the heading, its line and the two boxes", async () => {
    await renderLoaded();
    expect(screen.getByText("Your data and the messages you get from us.")).toBeInTheDocument();
    for (const name of ["Messages from Aarvion", "What you agreed to"])
      expect(screen.getByRole("heading", { name })).toBeInTheDocument();
    expect(text()).toContain(C.newsNote);
  });
});

describe("PrivacyPage: messages and consents", () => {
  it("the switch reads aria-checked from the profile, and a click turns it on with a toast", async () => {
    await renderLoaded();
    expect(switchEl()).toHaveAttribute("aria-checked", "false");
    const on: ProfileView = {
      ...PROFILE,
      consents: {
        ...PROFILE.consents!,
        marketing: { optedIn: true, at: "2026-12-02T00:00:00.000Z" },
      },
    };
    mark.mockResolvedValue({ ok: true, profile: on });
    await userEvent.click(switchEl());
    expect(mark).toHaveBeenCalledWith(true);
    await waitFor(() => expect(switchEl()).toHaveAttribute("aria-checked", "true"));
    await waitFor(() =>
      expect(live()).toHaveTextContent("You’ll hear about new Aarvion medicines"),
    );
  });

  it("turning it off says so", async () => {
    const on: ProfileView = {
      ...PROFILE,
      consents: {
        ...PROFILE.consents!,
        marketing: { optedIn: true, at: "2026-12-02T00:00:00.000Z" },
      },
    };
    await renderLoaded(on);
    expect(switchEl()).toHaveAttribute("aria-checked", "true");
    mark.mockResolvedValue({ ok: true, profile: PROFILE });
    await userEvent.click(switchEl());
    expect(mark).toHaveBeenCalledWith(false);
    await waitFor(() =>
      expect(live()).toHaveTextContent("We won’t send you news about new medicines"),
    );
  });

  it("ignores a second click while the first is in flight, and keeps focus on the switch", async () => {
    await renderLoaded();
    let done!: (v: Awaited<ReturnType<typeof setMarketing>>) => void;
    mark.mockReturnValue(new Promise((r) => (done = r)));
    await userEvent.click(switchEl());
    await userEvent.click(switchEl());
    expect(mark).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(switchEl());
    await act(async () => done({ ok: true, profile: PROFILE }));
  });

  it("a failed change leaves the switch as it was and says why", async () => {
    await renderLoaded();
    mark.mockResolvedValueOnce({ ok: false, error: "rate_limited", retryAfterSec: 3600 });
    await userEvent.click(switchEl());
    expect(await screen.findByText(C.saveRateLimited("1 hour"))).toBeInTheDocument();
    expect(switchEl()).toHaveAttribute("aria-checked", "false");
    mark.mockResolvedValueOnce({ ok: false, error: "network" });
    await userEvent.click(switchEl());
    expect(await screen.findByText(/Something went wrong/)).toBeInTheDocument();
  });

  it("a 401 on the change shows the sign-in panel", async () => {
    await renderLoaded();
    mark.mockResolvedValueOnce({ ok: false, error: "unauthenticated" });
    await userEvent.click(switchEl());
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
  });

  it("without a consent record it says Not recorded and shows no switch", async () => {
    await renderLoaded({ ...PROFILE, consents: null });
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getAllByText("Not recorded").length).toBeGreaterThan(0);
    expect(text()).toContain(C.newsNote);
  });

  it("a 409 no_consent_record from the change turns the switch into Not recorded", async () => {
    await renderLoaded();
    mark.mockResolvedValueOnce({ ok: false, error: "no_consent_record" });
    await userEvent.click(switchEl());
    await waitFor(() => expect(screen.queryByRole("switch")).toBeNull());
    expect(screen.getAllByText("Not recorded").length).toBeGreaterThan(0);
  });

  it("shows the Terms and 18+ lines with their dates, and links the two policies", async () => {
    await renderLoaded();
    expect(text()).toContain(
      "Terms of Use and Privacy Policy (version 2026-11), accepted 2 Nov 2026",
    );
    expect(text()).toContain("You confirmed you are 18 or older on 2 Nov 2026");
    const box = screen.getByRole("heading", { name: "What you agreed to" }).closest(".box")!;
    expect(within(box as HTMLElement).getByRole("link", { name: "Terms of Use" })).toHaveAttribute(
      "href",
      "/legal/terms",
    );
    expect(
      within(box as HTMLElement).getByRole("link", { name: "Privacy Policy" }),
    ).toHaveAttribute("href", "/legal/privacy");
  });
});

describe("PrivacyPage: signed out elsewhere", () => {
  it("the watch replaces the page, clears the live region, and drops late answers", async () => {
    await renderLoaded();
    // A change in flight when the session ends.
    let done!: (v: Awaited<ReturnType<typeof setMarketing>>) => void;
    mark.mockReturnValue(new Promise((r) => (done = r)));
    await userEvent.click(switchEl());
    session.mockResolvedValue({ state: "out" });
    await wake();
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
    await act(async () => done({ ok: true, profile: PROFILE }));
    expect(live()).not.toHaveTextContent("You’ll hear");
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("a different user replaces the page, and a change answered after that shows nothing", async () => {
    await renderLoaded();
    let done!: (v: Awaited<ReturnType<typeof setMarketing>>) => void;
    mark.mockReturnValue(new Promise((r) => (done = r)));
    await userEvent.click(switchEl());
    session.mockResolvedValue({ state: "in", name: "Ravi", id: "bbb" });
    await wake();
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    await act(async () => done({ ok: true, profile: PROFILE }));
    expect(screen.queryByRole("switch")).toBeNull();
    expect(live()).not.toHaveTextContent("You’ll hear");
  });
});

describe("PrivacyPage: toast after the person leaves", () => {
  const ON: ProfileView = {
    ...PROFILE,
    consents: {
      ...PROFILE.consents!,
      marketing: { optedIn: true, at: "2026-12-02T00:00:00.000Z" },
    },
  };
  async function withToast() {
    await renderLoaded();
    mark.mockResolvedValue({ ok: true, profile: ON });
    await userEvent.click(switchEl());
    expect(
      await screen.findByText("You’ll hear about new Aarvion medicines", {
        selector: ".toast *, .toast",
      }),
    ).toBeInTheDocument();
  }

  it("is gone after the session ends elsewhere", async () => {
    await withToast();
    session.mockResolvedValue({ state: "out" });
    await wake();
    await screen.findByRole("heading", { name: C.signedOutTitle });
    await waitFor(() => expect(document.querySelector(".toast")).toBeNull());
  });

  it("is gone after another user signs in", async () => {
    await withToast();
    session.mockResolvedValue({ state: "in", name: "Ravi", id: "bbb" });
    await wake();
    await screen.findByRole("heading", { name: C.signedOutTitle });
    await waitFor(() => expect(document.querySelector(".toast")).toBeNull());
  });
});

describe("PrivacyPage: copy", () => {
  it("says nothing that findClaims flags", async () => {
    const { container } = await renderLoaded();
    expect(findClaims(container.textContent ?? "")).toEqual([]);
  });
});
