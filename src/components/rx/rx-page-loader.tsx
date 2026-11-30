"use client";

import { lazy, Suspense } from "react";
import { RX_PAGE_COPY } from "./rx-page-copy";

/**
 * Loads the /account/prescriptions body as its own chunk, behind a leaf Suspense with a static
 * fallback (the CartPageLoader pattern): the modules it shares with other routes then never hoist
 * into the chunk every page loads.
 */
const RxPage = lazy(() => import("./rx-page").then((m) => ({ default: m.RxPage })));

/** The static fallback, and what the page shows while it asks the session and the list. */
export function RxLoading() {
  return (
    <div className="rx-page" aria-busy="true">
      <p>{RX_PAGE_COPY.loading}</p>
    </div>
  );
}

export function RxPageLoader() {
  return (
    <Suspense fallback={<RxLoading />}>
      <RxPage />
    </Suspense>
  );
}
