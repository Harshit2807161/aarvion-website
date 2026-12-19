"use client";

import { useEffect } from "react";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { useSignedOutPanelShown } from "./sign-in-panel";

/**
 * The client half of the account rail, mounted once by the static `AccountShell`:
 * - On a phone the rail is a row of pills that scrolls sideways; the current one is scrolled
 *   into view on load, so /account/orders never opens with "Orders" off-screen (V2 m9). Only the
 *   row moves, never the page.
 * - Sign out under the rail, left out while the section shows its signed-out panel: nobody is
 *   signed in then, so there is nothing to sign out of (V2 m6).
 */
export function AccountSignOut({ className }: { className?: string }) {
  useEffect(() => {
    const current = document.querySelector<HTMLElement>(".acct-side .tabs [aria-current='page']");
    const row = current?.parentElement;
    if (!current || !row || row.scrollWidth <= row.clientWidth) return;
    const at = current.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    row.scrollLeft += at.left - box.left - (row.clientWidth - at.width) / 2;
  }, []);
  return useSignedOutPanelShown() ? null : <SignOutButton className={className} />;
}
