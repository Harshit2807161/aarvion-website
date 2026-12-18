"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { BrandMark } from "@/components/base/brand-mark";
import type { StaffCap } from "@/server/admin/permissions";
import type { StaffRole } from "@/server/auth/roles";
import { ADMIN_COPY } from "./admin-copy";

/** `GET /api/admin/me`: who is signed in and what they may do. */
export type StaffMe = {
  id: string;
  displayName: string;
  role: StaffRole;
  caps: StaffCap[];
  idleMs: number;
};

const StaffContext = createContext<StaffMe | null>(null);

/** The signed-in staff member. Pages render only under the gate, so this is never null there. */
export function useStaff(): StaffMe {
  const me = useContext(StaffContext);
  if (!me) throw new Error("useStaff must be used under AdminGate");
  return me;
}

/**
 * Whether `me` holds `cap`, by the server's own answer: `/api/admin/me` lists the caps with the
 * registration-number rule for `rx.decide` already applied, which `can()` cannot see from a role.
 * It only hides what the API would refuse; the routes check again.
 */
export const hasCap = (me: StaffMe, cap: StaffCap) => me.caps.includes(cap);

const ICONS = {
  dash: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </>
  ),
  rx: (
    <>
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4" />
      <path d="M9 13l2 2 4-4" />
    </>
  ),
  orders: (
    <>
      <path d="M3.5 7.5 12 3l8.5 4.5v9L12 21l-8.5-4.5z" />
      <path d="M3.5 7.5 12 12l8.5-4.5M12 12v9" />
    </>
  ),
  queues: (
    <>
      <path d="M12 3.5 22 20H2z" />
      <path d="M12 10v4.5M12 17.5v.01" />
    </>
  ),
  products: (
    <>
      <path d="M10.5 20a4.5 4.5 0 0 1-6.4-6.4l9.5-9.5a4.5 4.5 0 0 1 6.4 6.4z" />
      <path d="M8.5 8.5l7 7" />
    </>
  ),
  staff: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6" />
      <circle cx="17.5" cy="9" r="2.5" />
      <path d="M17 14.2c2.8.2 4.5 2.1 4.5 5" />
    </>
  ),
  mail: (
    <>
      <rect x="3" y="5.5" width="18" height="13" rx="2" />
      <path d="M3.5 7l8.5 6 8.5-6" />
    </>
  ),
  inbox: (
    <>
      <path d="M3 13.5 5.5 5h13l2.5 8.5V19H3z" />
      <path d="M3 13.5h5l1.5 2.5h5l1.5-2.5h5" />
    </>
  ),
  out: <path d="M10 4H5v16h5M15 8l4 4-4 4M19 12H9" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
} as const;

function AdminIcon({ name, small }: { name: keyof typeof ICONS; small?: boolean }) {
  return (
    <svg
      className={small ? "icon sm" : "icon"}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      {ICONS[name]}
    </svg>
  );
}

/**
 * The admin pages that exist. A nav item whose page is not listed here is hidden, so staff are
 * never sent to a 404. D15 to D21 each add their page's href when they build it.
 */
export const ADMIN_LIVE_PAGES: readonly string[] = [
  "/admin",
  "/admin/prescriptions",
  "/admin/prescriptions/[id]",
  "/admin/orders",
  "/admin/orders/[number]",
  "/admin/products",
  "/admin/staff",
  "/admin/notifications",
  "/admin/queues",
  "/admin/enquiries",
];

const NAV = [
  { key: "dashboard", href: "/admin", cap: "dashboard.read", icon: "dash" },
  { key: "prescriptions", href: "/admin/prescriptions", cap: "rx.read", icon: "rx" },
  { key: "orders", href: "/admin/orders", cap: "orders.read", icon: "orders" },
  { key: "queues", href: "/admin/queues", cap: "queues.act", icon: "queues" },
  { key: "products", href: "/admin/products", cap: "products.edit", icon: "products" },
  { key: "messages", href: "/admin/notifications", cap: "notify.act", icon: "mail" },
  { key: "enquiries", href: "/admin/enquiries", cap: "enquiries.read", icon: "inbox" },
  { key: "staff", href: "/admin/staff", cap: "staff.read", icon: "staff" },
] as const satisfies readonly {
  key: keyof typeof ADMIN_COPY.nav;
  href: string;
  cap: StaffCap;
  icon: keyof typeof ICONS;
}[];

const isCurrent = (pathname: string, href: string) =>
  pathname === href || (href !== "/admin" && pathname.startsWith(`${href}/`));

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]!.toUpperCase())
    .join("");

/** m:ss, rounded up like the prototype, so the last second reads 0:01. */
export function formatClock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * The prototype's "Still there?" toast, with a live countdown. Not the storefront `toast()`:
 * that one dismisses itself after a few seconds and holds one action. This stays until the
 * user answers or the clock runs out, takes focus on "Stay signed in" and gives it back after. While a sign-out from it is in flight
 * both buttons are disabled and focus rests on the dialog.
 */
function IdleWarning({
  until,
  onStay,
  onSignOut,
  signingOut = false,
}: {
  until: number;
  onStay: () => void;
  onSignOut: () => void;
  signingOut?: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  const stay = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    stay.current?.focus({ preventScroll: true });
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);
  // Both buttons disable while the sign-out request runs, and a disabled button loses focus (to
  // <body>, so a keyboard user would start over from the top of the page). The dialog itself is
  // the next sensible place: a screen reader re-reads its title and text, Tab reaches the buttons
  // again if the sign-out fails.
  useEffect(() => {
    if (signingOut) dialog.current?.focus({ preventScroll: true });
  }, [signingOut]);
  return (
    <div className="idle-warning-wrap">
      <div
        ref={dialog}
        tabIndex={-1}
        className="idle-warning"
        role="alertdialog"
        aria-labelledby="idle-title"
        aria-describedby="idle-text"
      >
        <AdminIcon name="clock" />
        <div>
          <div className="t-title" id="idle-title">
            {ADMIN_COPY.idle.title}
          </div>
          <div className="t-sub" id="idle-text">
            {ADMIN_COPY.idle.warning(formatClock(until - now))}
          </div>
          <div className="idle-actions">
            <button ref={stay} type="button" className="btn" onClick={onStay} disabled={signingOut}>
              {ADMIN_COPY.idle.stay}
            </button>
            <button type="button" className="btn quiet" onClick={onSignOut} disabled={signingOut}>
              {ADMIN_COPY.idle.signOut}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * The frame of every admin page: skip link, the rail with the nav items this staff member may
 * use, the top bar with who is signed in, and the page's single `main#main`. A page renders its
 * content only (never its own `<main>`). Rendered by `AdminGate` once `/api/admin/me` says yes.
 */
export function AdminShell({
  me,
  warning,
  onSignOut,
  onStay,
  signingOut = false,
  signOutFailed = false,
  livePages = ADMIN_LIVE_PAGES,
  children,
}: {
  me: StaffMe;
  /** When set, the idle warning shows, counting down to this time (`Date.now()` scale). */
  warning: number | null;
  onSignOut: () => void;
  onStay: () => void;
  /** A sign-out request is in flight. */
  signingOut?: boolean;
  /** The last sign-out request failed: the session is still live. */
  signOutFailed?: boolean;
  /** Pages that exist; nav items for any other are hidden. */
  livePages?: readonly string[];
  children: ReactNode;
}) {
  const pathname = usePathname();
  return (
    <StaffContext.Provider value={me}>
      <a className="skip" href="#main">
        {ADMIN_COPY.skip}
      </a>
      <div className="shell">
        <aside className="rail" aria-label={ADMIN_COPY.railLabel}>
          <Link className="brand" href="/admin" aria-label={ADMIN_COPY.homeLabel}>
            <BrandMark className="brand-logo" height={40} variant="reversed" alt="" />
            {/* eslint-disable-next-line @next/next/no-img-element -- static SVG, shown when the rail collapses */}
            <img
              className="brand-mark"
              src="/brand/aarvion-mark-white.svg"
              alt=""
              width={40}
              height={9}
            />
            <span className="brand-role">{ADMIN_COPY.brandRole}</span>
          </Link>
          <hr className="perf" />
          <nav aria-label={ADMIN_COPY.navLabel}>
            <ul className="nav">
              {NAV.filter((item) => livePages.includes(item.href) && hasCap(me, item.cap)).map(
                (item) => (
                  <li key={item.key}>
                    <Link
                      href={item.href}
                      prefetch={false}
                      title={ADMIN_COPY.nav[item.key]}
                      aria-current={isCurrent(pathname, item.href) ? "page" : undefined}
                    >
                      <AdminIcon name={item.icon} />
                      <span className="label">{ADMIN_COPY.nav[item.key]}</span>
                    </Link>
                  </li>
                ),
              )}
            </ul>
          </nav>
        </aside>
        <div className="stage">
          <header className="topbar">
            <span />
            <div className="me">
              <span className="avatar" aria-hidden="true">
                {initials(me.displayName)}
              </span>
              <span className="me-text">
                <span className="me-name">{me.displayName}</span>
                <span className="me-role">{ADMIN_COPY.roles[me.role]}</span>
              </span>
              <button type="button" className="btn sm" onClick={onSignOut} disabled={signingOut}>
                <AdminIcon name="out" small />
                {ADMIN_COPY.signOut}
              </button>
            </div>
          </header>
          {signOutFailed && (
            <div className="signout-error" role="alert">
              <span>{ADMIN_COPY.signOutFailed}</span>
              <button type="button" className="btn sm" onClick={onSignOut} disabled={signingOut}>
                {ADMIN_COPY.retry}
              </button>
            </div>
          )}
          <main id="main" className="page" tabIndex={-1}>
            {children}
          </main>
        </div>
      </div>
      {warning !== null && (
        <IdleWarning
          until={warning}
          onStay={onStay}
          onSignOut={onSignOut}
          signingOut={signingOut}
        />
      )}
    </StaffContext.Provider>
  );
}
