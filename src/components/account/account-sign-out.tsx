"use client";

import { SignOutButton } from "@/components/auth/sign-out-button";
import { useSignedOutPanelShown } from "./sign-in-panel";

/**
 * Sign out under the account rail, left out while the section shows its signed-out panel:
 * nobody is signed in then, so there is nothing to sign out of (V2 m6).
 */
export function AccountSignOut({ className }: { className?: string }) {
  return useSignedOutPanelShown() ? null : <SignOutButton className={className} />;
}
