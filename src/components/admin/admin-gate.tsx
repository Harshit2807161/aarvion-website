"use client";

import "./zod-jitless"; // first: see that file
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createActivityChannel, type ActivityKind } from "./activity-channel";
import { isPersonActivity } from "./activity-event";
import { ROUTES } from "@/config/routes";
import { ADMIN_SIGNED_OUT_EVENT, adminFetch, lastAdminAnswerAt } from "./admin-api";
import { readFailureText, type ReadFailure } from "./read-failure";
import { ADMIN_COPY } from "./admin-copy";
import { AdminShell, type StaffMe } from "./admin-shell";
import { createIdleTimer } from "./idle-timer";

export { useStaff, type StaffMe } from "./admin-shell";

type Phase =
  | { kind: "loading" }
  | { kind: "failed"; failure: ReadFailure }
  | { kind: "signedOut"; idle: boolean }
  | { kind: "noAccess" }
  | { kind: "ok"; me: StaffMe };

/** Cross-tab posts are at most this often; the idle window is 28 minutes. */
const ACTIVITY_POST_MS = 5000;

/**
 * Activity sends one `/api/admin/me` once the server's last answer is older than this, so the
 * server's 30-minute idle window follows the person and not only their requests (D24 I1).
 */
export const KEEP_ALIVE_AFTER_MS = 5 * 60_000;
/** A 200 whose body is not a staff profile: the server's fault, worded as such. */
const NOT_A_PROFILE: ReadFailure = { status: 500, error: "server" };

const isMe = (v: unknown): v is StaffMe =>
  typeof v === "object" &&
  v !== null &&
  typeof (v as StaffMe).displayName === "string" &&
  typeof (v as StaffMe).role === "string" &&
  Object.hasOwn(ADMIN_COPY.roles, (v as StaffMe).role) &&
  Array.isArray((v as StaffMe).caps);

/** Where the sign-in link returns to: the current admin page, else the dashboard. */
function signInHref(pathname: string): string {
  const next = pathname === "/admin" || pathname.startsWith("/admin/") ? pathname : "/admin";
  return `${ROUTES.login}?next=${encodeURIComponent(next)}`;
}

/** One message to the other tabs, over a short-lived channel (the tab's own listener is separate). */
function announce(kind: ActivityKind) {
  const channel = createActivityChannel(() => {});
  channel.post(kind);
  channel.close();
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  return (
    <main id="main" className="signed-out">
      <div>
        {/* eslint-disable-next-line @next/next/no-img-element -- static SVG */}
        <img src="/brand/aarvion-mark-white.svg" alt="" width={64} height={14} />
        <h1 ref={heading} tabIndex={-1}>
          {title}
        </h1>
        {children}
      </div>
    </main>
  );
}

/**
 * The staff gate every admin page sits behind. Admin pages render no data (it loads after
 * hydration from the API), so the gate asks `/api/admin/me` after hydration; nothing of the admin UI renders until it says
 * yes, so a customer or a visitor gets a sign-in panel and nothing else. The routes behind it
 * check the staff session again on every call (`requireStaff`): this is the experience, not the
 * security boundary.
 *
 * It also owns the idle clock. Staff sessions end after 30 minutes without a request; the
 * client warns at 28 and signs out at 30 (`idle-timer.ts`). Admin pages must not poll, or
 * their requests would slide the server's window and the session would never end. But someone
 * reading a prescription and filling a form makes no request for many minutes while the client
 * counts their clicks and keys as activity, so the server's window would lapse under them and
 * the form would be lost to a 401. So activity (the same events the client's clock counts)
 * sends one `/api/admin/me` when the server last answered more than `KEEP_ALIVE_AFTER_MS` ago:
 * driven by the person and throttled, so it is not a poll, and an idle tab still signs out.
 */
export function AdminGate({
  children,
  livePages,
  smsOffered = true,
}: {
  children: ReactNode;
  /** Pages that exist (default `ADMIN_LIVE_PAGES`); for tests of the nav. */
  livePages?: readonly string[];
  /** False while SMS is off (the layout reads it): staff too sign in by email only. */
  smsOffered?: boolean;
}) {
  const pathname = usePathname();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [warnUntil, setWarnUntil] = useState<number | null>(null);
  // Bumped by "Stay signed in" to start a fresh idle clock.
  const [epoch, setEpoch] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const warnRef = useRef<number | null>(null);
  // Set once this tab has told the others the session is over, so a burst of 401s, or the
  // logout call's own 401, posts one message. Cleared when a staff profile loads.
  const announcedOut = useRef(false);
  useEffect(() => {
    warnRef.current = warnUntil;
  }, [warnUntil]);
  const me = phase.kind === "ok" ? phase.me : null;
  const announceOut = useCallback(() => {
    if (announcedOut.current) return;
    announcedOut.current = true;
    announce("signedOut");
  }, []);
  // Counts sign-outs heard from other tabs, so a `/me` that was in flight when one arrived is
  // dropped: it may have been answered before the session ended.
  const outHeard = useRef(0);
  const keepAliveInFlight = useRef(false);

  // Another tab ended the session: nothing of the admin may stay on this screen. This listens
  // from mount, not only once `/me` has answered, so a tab that is still loading hears it too.
  useEffect(() => {
    const channel = createActivityChannel((kind) => {
      if (kind !== "signedOut") return;
      outHeard.current += 1;
      announcedOut.current = true; // it told the rest already
      setWarnUntil(null);
      // Keep this tab's own idle sign-out (its message reaches this listener too).
      setPhase((p) => (p.kind === "signedOut" ? p : { kind: "signedOut", idle: false }));
    });
    return () => channel.close();
  }, []);

  useEffect(() => {
    let live = true;
    const heard = outHeard.current;
    void adminFetch<unknown>("/api/admin/me").then((r) => {
      if (!live || outHeard.current !== heard) return;
      if (r.ok) {
        if (isMe(r.data)) {
          announcedOut.current = false;
          setPhase({ kind: "ok", me: r.data });
          announce("activity"); // opening a tab is activity: the other tabs' clocks restart
        } else setPhase({ kind: "failed", failure: NOT_A_PROFILE });
      } else if (r.status === 401) setPhase({ kind: "signedOut", idle: false });
      else if (r.status === 403) setPhase({ kind: "noAccess" });
      else setPhase({ kind: "failed", failure: r });
    });
    return () => {
      live = false;
    };
  }, [attempt]);

  // Any admin API call that finds the session gone ends up here.
  useEffect(() => {
    const gone = () => {
      setWarnUntil(null);
      setPhase((p) => (p.kind === "signedOut" ? p : { kind: "signedOut", idle: false }));
      announceOut(); // the other tabs share this dead session: they drop their data too
    };
    window.addEventListener(ADMIN_SIGNED_OUT_EVENT, gone);
    return () => window.removeEventListener(ADMIN_SIGNED_OUT_EVENT, gone);
  }, [announceOut]);

  // Idle expiry hides the UI first and ends the session after: by then the server's own idle
  // window has lapsed too, so a failed request changes nothing.
  const expire = useCallback(() => {
    setWarnUntil(null);
    setPhase({ kind: "signedOut", idle: true });
    announceOut();
    void adminFetch("/api/auth/logout", { method: "POST" });
  }, [announceOut]);

  // A manual sign-out says "signed out" only once the server has ended the session: if the
  // request fails the cookie is still live, and the next person at a shared computer would walk
  // straight back in. A 401 means it was already gone (the event shows the panel).
  const signOut = useCallback(async () => {
    setSigningOut(true);
    setSignOutFailed(false);
    const r = await adminFetch("/api/auth/logout", { method: "POST" });
    setSigningOut(false);
    if (r.ok || r.status === 401) {
      setWarnUntil(null);
      setPhase({ kind: "signedOut", idle: false });
      announceOut();
    } else setSignOutFailed(true);
  }, [announceOut]);

  useEffect(() => {
    if (!me) return;
    const timer = createIdleTimer({
      warnMs: 1_680_000,
      idleMs: 1_800_000,
      now: () => Date.now(),
      onWarn: (remaining) => setWarnUntil(Date.now() + remaining),
      onExpire: expire,
    });
    // Activity in another tab counts here too, and a tab that is showing the warning closes it
    // (someone is working) and starts a fresh clock. We sign out only if no tab saw activity.
    const channel = createActivityChannel((kind) => {
      if (kind === "signedOut") return; // the gate's own listener above
      if (warnRef.current !== null) {
        setWarnUntil(null);
        setEpoch((n) => n + 1);
      } else timer.activity();
    });
    let lastPost = 0;
    const activity = (e: Event) => {
      if (!isPersonActivity(e)) return; // a held key's repeats, or a script's events
      if (warnRef.current !== null) return; // does not count while the warning shows
      timer.activity();
      const now = Date.now();
      if (now - lastPost >= ACTIVITY_POST_MS) {
        lastPost = now;
        channel.post("activity");
      }
      if (!keepAliveInFlight.current && now - lastAdminAnswerAt() > KEEP_ALIVE_AFTER_MS) {
        // A 401 here reaches the signed-out event like any other call.
        keepAliveInFlight.current = true;
        void adminFetch("/api/admin/me").finally(() => {
          keepAliveInFlight.current = false;
        });
      }
    };
    const events = ["pointerdown", "keydown", "wheel"] as const;
    for (const e of events) document.addEventListener(e, activity, { passive: true });
    return () => {
      timer.stop();
      channel.close();
      for (const e of events) document.removeEventListener(e, activity);
    };
  }, [me, epoch, expire]);

  const stay = useCallback(() => {
    // Any API call slides the server's idle window; /me is the cheapest. A 401 reaches the
    // signed-out event. On a network failure the warning stays and the countdown goes on.
    void adminFetch("/api/admin/me").then((r) => {
      if (!r.ok) return;
      setWarnUntil(null);
      setEpoch((n) => n + 1);
      announce("stay");
    });
  }, []);

  if (phase.kind === "ok")
    return (
      <AdminShell
        me={phase.me}
        warning={warnUntil}
        onSignOut={() => void signOut()}
        onStay={stay}
        signingOut={signingOut}
        signOutFailed={signOutFailed}
        livePages={livePages}
      >
        {children}
      </AdminShell>
    );

  if (phase.kind === "signedOut")
    return (
      <Panel title={ADMIN_COPY.gate.signInTitle}>
        <p>
          {phase.idle
            ? ADMIN_COPY.idle.expired
            : smsOffered
              ? ADMIN_COPY.gate.signInHelp
              : ADMIN_COPY.gate.signInHelpEmail}
        </p>
        <Link className="btn primary" href={signInHref(pathname)}>
          {ADMIN_COPY.gate.signIn}
        </Link>
      </Panel>
    );

  if (phase.kind === "noAccess")
    return (
      <Panel title={ADMIN_COPY.gate.noAccess}>
        <p>{ADMIN_COPY.gate.noAccessHelp}</p>
        <Link className="btn primary" href={ROUTES.home}>
          {ADMIN_COPY.gate.backToStore}
        </Link>
      </Panel>
    );

  if (phase.kind === "failed")
    return (
      <Panel title={readFailureText(ADMIN_COPY.readFailure.subjects.gate, phase.failure)}>
        <button
          type="button"
          className="btn primary"
          onClick={() => {
            setPhase({ kind: "loading" });
            setAttempt((n) => n + 1);
          }}
        >
          {ADMIN_COPY.gate.retry}
        </button>
      </Panel>
    );

  return (
    <main id="main" className="signed-out" aria-busy="true">
      <p>{ADMIN_COPY.gate.loading}</p>
    </main>
  );
}
