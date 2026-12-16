"use client";

import { lazy, Suspense } from "react";
import { ProfileLoading } from "./profile-loading";

/**
 * Loads the /account/addresses body as its own chunk, behind a leaf Suspense with a static
 * fallback (the ProfileLoader pattern), so none of it is in any page's first-load JS.
 */
const AddressesPage = lazy(() =>
  import("./addresses-page").then((m) => ({ default: m.AddressesPage })),
);

export function AddressesLoader() {
  return (
    <Suspense fallback={<ProfileLoading />}>
      <AddressesPage />
    </Suspense>
  );
}
