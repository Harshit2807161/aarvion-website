"use client";

import { useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { fetchSessionState } from "@/components/auth/session-state";

/**
 * Calls `onSignedOut` when the session has ended somewhere else (another tab signed out, or it
 * expired) while this page, which shows private data, sat open. It asks `fetchSessionState()`
 * when the tab becomes visible and when the window gets focus, never more than one request at
 * a time. `out` fires the callback, and so does `in` with a different user id than the page was
 * showing (on a shared device someone else signed in): the page must not keep the first person's
 * data for the second. `userId` is the id the page loaded with; without it the first id seen is the
 * baseline. `unknown` (offline, a 5xx) and `in` for the same user (or with no id) change nothing,
 * so a flaky network never blanks the page. `enabled` is false while there is nothing to hide.
 *
 * A page restored from the back/forward cache (`pageshow` with `persisted`: Back after Sign out on a
 * shared device) is the page as the last person left it. It is hidden at once, without waiting on
 * the network: `onRestore` (or `onSignedOut`) runs synchronously when data shows, and then the page
 * reloads, as the checkout does (checkout-flow.tsx), so the next read decides what shows.
 */
export function useSignedOutWatch(
  onSignedOut: () => void,
  enabled: boolean,
  userId?: string | null,
  onRestore?: () => void,
): void {
  const callback = useRef(onSignedOut);
  const restore = useRef(onRestore);
  const showing = useRef(enabled);
  const baseline = useRef<string | null>(userId ?? null);
  useEffect(() => {
    callback.current = onSignedOut;
    restore.current = onRestore;
    showing.current = enabled;
    if (userId) baseline.current = userId;
  });

  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      // Drawn before the browser paints the restored page, so its data never shows again.
      if (showing.current) flushSync(() => (restore.current ?? callback.current)());
      window.location.reload();
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let asking = false;
    const check = () => {
      if (asking) return;
      asking = true;
      void fetchSessionState().then(
        (s) => {
          asking = false;
          if (!alive) return;
          if (s.state === "out") callback.current();
          else if (s.state === "in" && s.id) {
            if (baseline.current === null) baseline.current = s.id;
            else if (baseline.current !== s.id) callback.current();
          }
        },
        () => {
          asking = false;
        },
      );
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", check);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", check);
    };
  }, [enabled]);
}
