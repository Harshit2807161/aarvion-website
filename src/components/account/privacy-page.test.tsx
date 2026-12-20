import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import { SIGNED_IN_EVENT } from "@/components/auth/events";
import { fetchSessionState } from "@/components/auth/session-state";
import { LiveRegion } from "@/components/feedback/live-region";
import { Toaster } from "@/components/feedback/toast";
import type { ProfileView } from "@/server/account/profile";
import {
  type DeletionRequestView,
  downloadExport,
  fetchProfile,
  getDeletionRequest,
  requestDeletion,
  setMarketing,
} from "./account-api";
import { ACCOUNT_COPY as C } from "./account-copy";
import { PrivacyPage } from "./privacy-page";

const openLogin = vi.hoisted(() => vi.fn());
vi.mock("@/components/auth/account-pill", () => ({ openLogin }));
vi.mock("@/components/auth/session-state", () => ({ fetchSessionState: vi.fn() }));
vi.mock("./account-api", () => ({
  fetchProfile: vi.fn(),
  setMarketing: vi.fn(),
  downloadExport: vi.fn(),
  getDeletionRequest: vi.fn(),
  requestDeletion: vi.fn(),
}));
const session = vi.mocked(fetchSessionState);
const getProfile = vi.mocked(fetchProfile);
const mark = vi.mocked(setMarketing);
const exportFile = vi.mocked(downloadExport);
const getDeletion = vi.mocked(getDeletionRequest);
const askDeletion = vi.mocked(requestDeletion);

const PROFILE: ProfileView = {
  name: "Asha Rao",
  phone: { value: "+919876543210", verifiedAt: "2026-11-01T00:00:00.000Z" },
  email: null,
  google: false,
  consents: {
    termsVersion: "2026-11",
    termsAt: "2026-11-02T10:00:00.000Z",
    adultAt: "2026-11-02T10:00:00.000Z",
    marketing: { optedIn: false, at: "2026-11-02T10:00:00.000Z" },
  },
};
const OPEN: DeletionRequestView = {
  id: "a".repeat(24),
  status: "open",
  reason: null,
  createdAt: "2026-12-01T05:00:00.000Z",
  closedAt: null,
};
const IN = { state: "in", name: "Asha", id: "aaa" } as const;
const text = () => document.body.textContent!.replace(/\s+/g, " ");
const live = () => document.getElementById("live")!;
/** Effects flushed first, so the watch's listener is attached before the event (docs/dev/testing.md). */
const wake = async () => {
  await act(async () => {});
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
};
const switchEl = () => screen.getByRole("switch", { name: C.newsLabel });
const deleteButton = () => screen.getByRole("button", { name: C.deleteButton });

function signedIn(profile: ProfileView = PROFILE, request: DeletionRequestView | null = null) {
  session.mockResolvedValue(IN);
  getProfile.mockResolvedValue({ ok: true, profile });
  getDeletion.mockResolvedValue({ ok: true, request });
}
async function renderLoaded(profile?: ProfileView, request?: DeletionRequestView | null) {
  signedIn(profile, request);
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

let created: Blob[];
let clicks: { download: string; href: string }[];
beforeEach(() => {
  vi.resetAllMocks();
  created = [];
  clicks = [];
  URL.createObjectURL = vi.fn((b: Blob | MediaSource) => {
    created.push(b as Blob);
    return "blob:aarvion-test";
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clicks.push({ download: this.download, href: this.href });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("PrivacyPage: loading", () => {
  it("never asks for the profile or the request when signed out", async () => {
    session.mockResolvedValue({ state: "out" });
    render(<PrivacyPage />);
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    expect(getProfile).not.toHaveBeenCalled();
    expect(getDeletion).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: C.signIn }).getAttribute("href")).toBe(
      "/login?next=%2Faccount%2Fprivacy",
    );
  });

  it("a 401 from either read shows the sign-in panel", async () => {
    session.mockResolvedValue(IN);
    getProfile.mockResolvedValue({ ok: true, profile: PROFILE });
    getDeletion.mockResolvedValue({ ok: false, error: "unauthenticated" });
    render(<PrivacyPage />);
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
  });

  it("a failed read says so, and Try again reads once more", async () => {
    session.mockResolvedValue(IN);
    getProfile.mockResolvedValue({ ok: false, error: "network" });
    getDeletion.mockResolvedValue({ ok: true, request: null });
    render(<PrivacyPage />);
    expect(await screen.findByText(C.failed)).toBeInTheDocument();
    getProfile.mockResolvedValue({ ok: true, profile: PROFILE });
    await userEvent.click(screen.getByRole("button", { name: C.retry }));
    expect(await screen.findByRole("heading", { name: "Privacy" })).toBeInTheDocument();
  });

  it("a failed deletion-status read says so, and Try again reads both once more", async () => {
    session.mockResolvedValue(IN);
    getProfile.mockResolvedValue({ ok: true, profile: PROFILE });
    getDeletion.mockResolvedValueOnce({ ok: false, error: "network" });
    render(<PrivacyPage />);
    expect(await screen.findByText(C.failed)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: C.deleteButton })).toBeNull();
    getDeletion.mockResolvedValue({ ok: true, request: OPEN });
    await userEvent.click(screen.getByRole("button", { name: C.retry }));
    expect(await screen.findByText(/Deletion requested on 1 Dec 2026/)).toBeInTheDocument();
  });

  it("shows the heading, its line and the four boxes", async () => {
    await renderLoaded();
    expect(screen.getByText("Your data and the messages you get from us.")).toBeInTheDocument();
    for (const name of [
      "Messages from Aarvion",
      "What you agreed to",
      "Download your data",
      "Delete your account",
    ])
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

describe("PrivacyPage: download", () => {
  it("saves the file through an object URL and an a[download] click, then revokes the URL", async () => {
    await renderLoaded();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const blob = new Blob(["{}"], { type: "application/json" });
    exportFile.mockResolvedValue({ ok: true, blob, filename: "aarvion-data-2026-11-30.json" });
    await userEvent.click(screen.getByRole("button", { name: "Download a copy" }));
    await waitFor(() => expect(clicks).toHaveLength(1));
    expect(created).toEqual([blob]);
    expect(clicks[0]).toEqual({
      download: "aarvion-data-2026-11-30.json",
      href: "blob:aarvion-test",
    });
    // Not at once: the browser may still be reading the blob.
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:aarvion-test");
    expect(document.querySelector("a[download]")).toBeNull();
    await waitFor(() => expect(live()).toHaveTextContent(C.exportReady));
  });

  it("is busy while it prepares, and one click sends one request", async () => {
    await renderLoaded();
    let done!: (v: Awaited<ReturnType<typeof downloadExport>>) => void;
    exportFile.mockReturnValue(new Promise((r) => (done = r)));
    await userEvent.click(screen.getByRole("button", { name: "Download a copy" }));
    const busy = await screen.findByRole("button", { name: "Preparing your file…" });
    await userEvent.click(busy);
    expect(exportFile).toHaveBeenCalledTimes(1);
    await act(async () => done({ ok: false, error: "network" }));
    expect(await screen.findByText(C.exportFailed)).toBeInTheDocument();
    expect(clicks).toHaveLength(0);
  });

  it("a 429 says five a day and the wait", async () => {
    await renderLoaded();
    exportFile.mockResolvedValue({ ok: false, error: "rate_limited", retryAfterSec: 3600 });
    await userEvent.click(screen.getByRole("button", { name: "Download a copy" }));
    expect(
      await screen.findByText("You can download your data 5 times a day. Try again in 1 hour."),
    ).toBeInTheDocument();
    expect(created).toHaveLength(0);
  });

  it("a file too large for one download and a 401 are said and handled", async () => {
    await renderLoaded();
    exportFile.mockResolvedValueOnce({ ok: false, error: "export_too_large" });
    await userEvent.click(screen.getByRole("button", { name: "Download a copy" }));
    expect(await screen.findByText(C.exportTooLarge)).toBeInTheDocument();
    exportFile.mockResolvedValueOnce({ ok: false, error: "unauthenticated" });
    await userEvent.click(screen.getByRole("button", { name: "Download a copy" }));
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
  });
});

describe("PrivacyPage: deletion", () => {
  it("the button opens the dialog; Keep closes it with no request and focus back on the button", async () => {
    await renderLoaded();
    expect(deleteButton()).toHaveAttribute("aria-haspopup", "dialog");
    expect(deleteButton()).toHaveClass("btn-danger-quiet");
    await userEvent.click(deleteButton());
    const dialog = await screen.findByRole("dialog", { name: "Delete your account?" });
    expect(dialog).toHaveTextContent(C.deleteDialogBody);
    expect(dialog).toHaveAccessibleDescription(C.deleteDialogBody);
    await userEvent.click(within(dialog).getByRole("button", { name: "Keep my account" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(askDeletion).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(deleteButton()));
  });

  it("Confirm posts once, closes, shows the open status with its date and focuses it", async () => {
    await renderLoaded();
    askDeletion.mockResolvedValue({ ok: true });
    getDeletion.mockResolvedValue({ ok: true, request: OPEN });
    await userEvent.click(deleteButton());
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Request deletion" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(askDeletion).toHaveBeenCalledTimes(1);
    const status = screen.getByText(
      "Deletion requested on 1 Dec 2026. We’ll finish it within 30 days.",
    );
    expect(status).toHaveAttribute("tabindex", "-1");
    await waitFor(() => expect(document.activeElement).toBe(status));
    expect(screen.queryByRole("button", { name: C.deleteButton })).toBeNull();
  });

  it("says the owner reviews it: no instant deletion, no cancel", async () => {
    await renderLoaded(PROFILE, OPEN);
    expect(text()).toContain("We’ll finish it within 30 days");
    expect(screen.queryByRole("button", { name: /cancel/i })).toBeNull();
    expect(screen.queryByRole("button", { name: C.deleteButton })).toBeNull();
  });

  it("an open request from an earlier visit shows its status instead of the button", async () => {
    await renderLoaded(PROFILE, OPEN);
    expect(screen.getByText(/Deletion requested on 1 Dec 2026/)).toBeInTheDocument();
  });

  it("refused for an open order says so and lets them ask again", async () => {
    await renderLoaded(PROFILE, {
      ...OPEN,
      status: "refused",
      reason: "open_orders",
      closedAt: OPEN.createdAt,
    });
    expect(text()).toContain(
      "We couldn’t delete your account because an order is still open. Ask again once it’s delivered or cancelled.",
    );
    expect(deleteButton()).toBeInTheDocument();
  });

  it("refused for any other reason says to contact us, with a link, and no button", async () => {
    for (const reason of ["staff_account", "legal_hold", "other"] as const) {
      const { unmount } = await renderLoaded(PROFILE, {
        ...OPEN,
        status: "refused",
        reason,
        closedAt: OPEN.createdAt,
      });
      expect(text()).toContain("We couldn’t delete your account. Contact us for help.");
      expect(screen.getByRole("link", { name: "Contact us" })).toHaveAttribute("href", "/contact");
      expect(screen.queryByRole("button", { name: C.deleteButton })).toBeNull();
      unmount();
    }
  });

  it("a finished request (the account was erased and made again) shows the button", async () => {
    await renderLoaded(PROFILE, { ...OPEN, status: "done", closedAt: OPEN.createdAt });
    expect(deleteButton()).toBeInTheDocument();
  });

  it("a 429 stays in the dialog with its wait and sends nothing more", async () => {
    await renderLoaded();
    askDeletion.mockResolvedValue({ ok: false, error: "rate_limited", retryAfterSec: 7200 });
    await userEvent.click(deleteButton());
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Request deletion" }));
    expect(await within(dialog).findByText(C.deleteLimited("2 hours"))).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("a network failure stays in the dialog; a 401 shows the sign-in panel", async () => {
    await renderLoaded();
    askDeletion.mockResolvedValueOnce({ ok: false, error: "network" });
    await userEvent.click(deleteButton());
    let dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Request deletion" }));
    expect(await within(dialog).findByText(C.deleteFailed)).toBeInTheDocument();
    askDeletion.mockResolvedValueOnce({ ok: false, error: "unauthenticated" });
    dialog = screen.getByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Request deletion" }));
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("when the status read after a request fails, it still shows the request as open today", async () => {
    await renderLoaded();
    askDeletion.mockResolvedValue({ ok: true });
    getDeletion.mockResolvedValue({ ok: false, error: "network" });
    await userEvent.click(deleteButton());
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Request deletion" }),
    );
    expect(
      await screen.findByText(/Deletion requested on \d{1,2} \w{3} \d{4}\./),
    ).toBeInTheDocument();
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

  it("a different user replaces the page, and a download finishing after that is not saved", async () => {
    await renderLoaded();
    let done!: (v: Awaited<ReturnType<typeof downloadExport>>) => void;
    exportFile.mockReturnValue(new Promise((r) => (done = r)));
    await userEvent.click(screen.getByRole("button", { name: "Download a copy" }));
    session.mockResolvedValue({ state: "in", name: "Ravi", id: "bbb" });
    await wake();
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    await act(async () =>
      done({ ok: true, blob: new Blob(["{}"]), filename: "aarvion-data-2026-11-30.json" }),
    );
    expect(clicks).toHaveLength(0);
    expect(created).toHaveLength(0);
  });

  it("a deletion confirmed after the session ended shows nothing of the account", async () => {
    await renderLoaded();
    let done!: (v: Awaited<ReturnType<typeof requestDeletion>>) => void;
    askDeletion.mockReturnValue(new Promise((r) => (done = r)));
    await userEvent.click(deleteButton());
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Request deletion" }),
    );
    session.mockResolvedValue({ state: "out" });
    await wake();
    expect(await screen.findByRole("heading", { name: C.signedOutTitle })).toBeInTheDocument();
    getDeletion.mockClear();
    await act(async () => done({ ok: true }));
    expect(getDeletion).not.toHaveBeenCalled();
    expect(text()).not.toContain("Deletion requested");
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

describe("PrivacyPage: who, and failures (P12 M1, M2)", () => {
  it("a session without a user id is a failure: nothing personal is asked for or shown", async () => {
    session.mockResolvedValue({ state: "in", name: "Asha" });
    render(<PrivacyPage />);
    expect(await screen.findByText(C.failed)).toBeInTheDocument();
    expect(getProfile).not.toHaveBeenCalled();
    expect(getDeletion).not.toHaveBeenCalled();
  });

  it("another user signing in in place clears the live region and the toast", async () => {
    await renderLoaded();
    mark.mockResolvedValue({
      ok: true,
      profile: {
        ...PROFILE,
        consents: {
          ...PROFILE.consents!,
          marketing: { optedIn: true, at: PROFILE.consents!.termsAt },
        },
      },
    });
    await userEvent.click(switchEl());
    await waitFor(() => expect(document.querySelector(".toast")).not.toBeNull());
    session.mockResolvedValue({ state: "in", name: "Ravi", id: "bbb" });
    getProfile.mockResolvedValue({ ok: true, profile: { ...PROFILE, name: "Ravi Kumar" } });
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    await waitFor(() => expect(document.querySelector(".toast")).toBeNull());
    expect(live()).toHaveTextContent("");
  });

  it("a failure is spoken, and Try again puts focus on the result", async () => {
    session.mockResolvedValue({ state: "unknown" });
    render(
      <>
        <PrivacyPage />
        <LiveRegion />
      </>,
    );
    await screen.findByText(C.failed);
    await waitFor(() => expect(live()).toHaveTextContent(C.failed));
    await userEvent.click(screen.getByRole("button", { name: C.retry }));
    await waitFor(() => expect(screen.getByText(C.failed).closest("p")).toHaveFocus());
  });
});

describe("PrivacyPage: fix-wave carries (P12 PR 4)", () => {
  it("a 429 in the dialog locks Request deletion until its wait has passed (P9 M4)", async () => {
    await renderLoaded();
    askDeletion.mockResolvedValue({ ok: false, error: "rate_limited", retryAfterSec: 1 });
    await userEvent.click(deleteButton());
    const dialog = await screen.findByRole("dialog");
    const go = within(dialog).getByRole("button", { name: "Request deletion" });
    await userEvent.click(go);
    await within(dialog).findByText(C.deleteLimited("1 minute"));
    expect(go).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(go);
    expect(askDeletion).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(go).not.toHaveAttribute("aria-disabled"), { timeout: 3_000 });
    await userEvent.click(go);
    expect(askDeletion).toHaveBeenCalledTimes(2);
  });

  it("a 401 in the dialog puts focus on the panel's Sign in, not the page (P9 M6)", async () => {
    await renderLoaded();
    askDeletion.mockResolvedValue({ ok: false, error: "unauthenticated" });
    await userEvent.click(deleteButton());
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Request deletion" }));
    await waitFor(() => expect(screen.getByRole("link", { name: C.signIn })).toHaveFocus());
  });

  it("when the status read after a request fails once, it reads again and shows the server's day (M7)", async () => {
    await renderLoaded();
    askDeletion.mockResolvedValue({ ok: true });
    getDeletion
      .mockResolvedValueOnce({ ok: false, error: "network" })
      .mockResolvedValueOnce({ ok: true, request: OPEN });
    await userEvent.click(deleteButton());
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Request deletion" }),
    );
    expect(await screen.findByText(C.deleteStatus("1 Dec 2026"))).toBeInTheDocument();
  });

  it("a download still being prepared is cancelled when the page leaves (P9 B N1)", async () => {
    await renderLoaded();
    exportFile.mockReturnValue(new Promise(() => {}));
    await userEvent.click(screen.getByRole("button", { name: C.exportButton }));
    const signal = exportFile.mock.calls[0]?.[0];
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal!.aborted).toBe(false);
    session.mockResolvedValue({ state: "out" });
    await wake();
    await screen.findByRole("heading", { name: C.signedOutTitle });
    expect(signal!.aborted).toBe(true);
  });
});

it("offers news by email only while SMS is off", async () => {
  signedIn();
  render(<PrivacyPage smsOffered={false} />);
  expect(await screen.findByRole("switch", { name: C.newsLabelEmail })).toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/SMS/);
});
