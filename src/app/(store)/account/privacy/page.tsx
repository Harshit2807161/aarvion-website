import type { Metadata } from "next";
import { AccountShell } from "@/components/account/account-shell";
import { PrivacyLoader } from "@/components/account/privacy-loader";
import { smsOffered } from "@/server/notifications/sms-config";

export const metadata: Metadata = { title: "Privacy", robots: { index: false } };

/**
 * /account/privacy: a static shell (the band, the account rail and the sheet). The consents, the
 * marketing switch, the data download and the deletion request are client-only, behind the
 * loader's leaf Suspense; the page never reads the session or any profile on the server.
 */
export default function AccountPrivacyPage() {
  return (
    <AccountShell current="privacy">
      <PrivacyLoader smsOffered={smsOffered()} />
    </AccountShell>
  );
}
