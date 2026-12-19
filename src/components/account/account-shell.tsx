import Link from "next/link";
import type { ReactNode } from "react";
import { Icon, type IconName } from "@/components/base/icon";
import { OperateShell } from "@/components/shell/operate-shell";
import { ACCOUNT_COPY } from "./account-copy";
import { AccountSignOut } from "./account-sign-out";
import { ACCOUNT_ROUTES, ACCOUNT_SECTIONS, type AccountSection } from "./account-routes";

const ICONS: Record<AccountSection, IconName> = {
  profile: "user",
  addresses: "pin",
  prescriptions: "file",
  orders: "box",
  privacy: "shield",
};

/**
 * The frame of every /account page (prototype account.html): the band, a rail of five links and
 * the section's body beside it. A server component and static: it reads no session, so the
 * sections stay private to their own client bodies. The rail is navigation, not a tab widget
 * (each section is its own URL), so the current link says `aria-current="page"`. Sign out sits
 * once under the rail, and only while the section is not showing its signed-out panel. `main#main` comes from `OperateShell`: render exactly one shell per page.
 */
export function AccountShell({
  current,
  children,
}: {
  current: AccountSection;
  children: ReactNode;
}) {
  return (
    <OperateShell title={ACCOUNT_COPY.title}>
      <div className="acct-grid">
        <div className="acct-side">
          <nav className="tabs" aria-label={ACCOUNT_COPY.rail}>
            {ACCOUNT_SECTIONS.map((section) => (
              <Link
                key={section}
                className="tab"
                href={ACCOUNT_ROUTES[section]}
                aria-current={section === current ? "page" : undefined}
              >
                <Icon name={ICONS[section]} />
                <span>{ACCOUNT_COPY[section]}</span>
              </Link>
            ))}
          </nav>
          <AccountSignOut className="acct-signout" />
        </div>
        <div className="tab-panel">{children}</div>
      </div>
    </OperateShell>
  );
}
