"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ROUTES } from "@/config/routes";
import { ADMIN_SIGNED_OUT_EVENT, adminFetch } from "./admin-api";
import { ADMIN_COPY } from "./admin-copy";
import { AdminShell, type StaffMe } from "./admin-shell";
import { createIdleTimer } from "./idle-timer";

export { useStaff, type StaffMe } from "./admin-shell";

type Phase =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "signedOut"; idle: boolean }
  | { kind: "noAccess" }
  | { kind: "ok"; me: StaffMe };

const isMe = (v: unknown): v is StaffMe =>
  typeof v === "object" &&
  v !== null &&
  typeof (v as StaffMe).displayName === "string" &&
  typeof (v as StaffMe).role === "string" &&
  Array.isArray((v as StaffMe).caps);

/** Where the sign-in link returns to: the current admin page, else the dashboard. */
function signInHref(pathname: string): string {
  const next = pathname === "/admin" || pathname.startsWith("/admin/") ? pathname : "/admin";
  return `${ROUTES.login}?next=${encodeURIComponent(next)}`;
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
 * The staff gate every admin page sits behind. Admin pages are static shells with no data, so
 * the gate asks `/api/admin/me` after hydration; nothing of the admin UI renders until it says
 * yes, so a customer or a visitor gets a sign-in panel and nothing else. The routes behind it
 * check the staff session again on every call (`requireStaff`): this is the experience, not the
 * security boundary.
 *
 * It also owns the idle clock. Staff sessions end after 30 minutes without a request; the
 * client warns at 28 and signs out at 30 (`idle-timer.ts`). Admin pages must not poll, or
 * their requests would slide the server's window and the session would never end.
 */
export function AdminGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [warnUntil, setWarnUntil] = useState<number | null>(null);
  // Bumped by "Stay signed in" to start a fresh idle clock.
  const [epoch, setEpoch] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const me = phase.kind === "ok" ? phase.me : null;

  useEffect(() => {
    let live = true;
    void adminFetch<unknown>("/api/admin/me").then((r) => {
      if (!live) return;
      if (r.ok) setPhase(isMe(r.data) ? { kind: "ok", me: r.data } : { kind: "failed" });
      else if (r.status === 401) setPhase({ kind: "signedOut", idle: false });
      else if (r.status === 403) setPhase({ kind: "noAccess" });
      else setPhase({ kind: "failed" });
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
    };
    window.addEventListener(ADMIN_SIGNED_OUT_EVENT, gone);
    return () => window.removeEventListener(ADMIN_SIGNED_OUT_EVENT, gone);
  }, []);

  const signOut = useCallback((idle: boolean) => {
    // Hide the admin UI first; the server call follows and its failure changes nothing here.
    setWarnUntil(null);
    setPhase({ kind: "signedOut", idle });
    void adminFetch("/api/auth/logout", { method: "POST" });
  }, []);

  useEffect(() => {
    if (!me) return;
    const timer = createIdleTimer({
      warnMs: 1_680_000,
      idleMs: 1_800_000,
      now: () => Date.now(),
      onWarn: (remaining) => setWarnUntil(Date.now() + remaining),
      onExpire: () => signOut(true),
    });
    const activity = () => timer.activity();
    const events = ["pointerdown", "keydown", "wheel"] as const;
    for (const e of events) document.addEventListener(e, activity, { passive: true });
    return () => {
      timer.stop();
      for (const e of events) document.removeEventListener(e, activity);
    };
  }, [me, epoch, signOut]);

  const stay = useCallback(() => {
    // Any API call slides the server's idle window; /me is the cheapest. A 401 reaches the
    // signed-out event. On a network failure the warning stays and the countdown goes on.
    void adminFetch("/api/admin/me").then((r) => {
      if (!r.ok) return;
      setWarnUntil(null);
      setEpoch((n) => n + 1);
    });
  }, []);

  if (phase.kind === "ok")
    return (
      <AdminShell me={phase.me} warning={warnUntil} onSignOut={() => signOut(false)} onStay={stay}>
        {children}
      </AdminShell>
    );

  if (phase.kind === "signedOut")
    return (
      <Panel title={ADMIN_COPY.gate.signInTitle}>
        <p>{phase.idle ? ADMIN_COPY.idle.expired : ADMIN_COPY.gate.signInHelp}</p>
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
      <Panel title={ADMIN_COPY.gate.loadFailed}>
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
