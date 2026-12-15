"use client";

import { lazy, Suspense } from "react";
import { ACCOUNT_COPY } from "./account-copy";

/**
 * Loads the /account body as its own chunk, behind a leaf Suspense with a static fallback (the
 * RxPageLoader pattern), so none of it is in any page's first-load JS.
 */
const ProfilePage = lazy(() => import("./profile-page").then((m) => ({ default: m.ProfilePage })));

/** The static fallback, and what the page shows while it asks the session and the profile. */
export function ProfileLoading() {
  return (
    <div className="acct-msg" aria-busy="true">
      <p>{ACCOUNT_COPY.loading}</p>
    </div>
  );
}

export function ProfileLoader() {
  return (
    <Suspense fallback={<ProfileLoading />}>
      <ProfilePage />
    </Suspense>
  );
}
