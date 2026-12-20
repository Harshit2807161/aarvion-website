import type { Metadata } from "next";
import { AccountShell } from "@/components/account/account-shell";
import { ProfileLoader } from "@/components/account/profile-loader";
import { googleSignInOffered } from "@/server/auth/google-config";
import { smsOffered } from "@/server/notifications/sms-config";

export const metadata: Metadata = { title: "Your account", robots: { index: false } };

/**
 * /account: a static shell (the band, the account rail and the sheet). The profile is client-only,
 * behind the loader's leaf Suspense; the page never reads the session or any profile on the server.
 */
export default function AccountPage() {
  return (
    <AccountShell current="profile">
      <ProfileLoader smsOffered={smsOffered()} googleOffered={googleSignInOffered()} />
    </AccountShell>
  );
}
