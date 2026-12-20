"use client";

import { lazy, Suspense } from "react";
import { ProfileLoading } from "./profile-loading";

/**
 * Loads the /account body as its own chunk, behind a leaf Suspense with a static fallback (the
 * RxPageLoader pattern), so none of it is in any page's first-load JS.
 */
const ProfilePage = lazy(() => import("./profile-page").then((m) => ({ default: m.ProfilePage })));

export function ProfileLoader({
  smsOffered,
  googleOffered,
}: {
  smsOffered?: boolean;
  googleOffered?: boolean;
}) {
  return (
    <Suspense fallback={<ProfileLoading />}>
      <ProfilePage smsOffered={smsOffered} googleOffered={googleOffered} />
    </Suspense>
  );
}
