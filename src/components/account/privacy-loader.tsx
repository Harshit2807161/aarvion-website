"use client";

import { lazy, Suspense } from "react";
import { ProfileLoading } from "./profile-loading";

/**
 * Loads the /account/privacy body as its own chunk, behind a leaf Suspense with the static
 * "Loading your account…" fallback (the ProfileLoader pattern), so none of it is in any page's
 * first-load JS.
 */
const PrivacyPage = lazy(() => import("./privacy-page").then((m) => ({ default: m.PrivacyPage })));

export function PrivacyLoader({ smsOffered }: { smsOffered?: boolean }) {
  return (
    <Suspense fallback={<ProfileLoading />}>
      <PrivacyPage smsOffered={smsOffered} />
    </Suspense>
  );
}
