"use client";

import { useEffect, useRef } from "react";
import { fetchSessionState } from "@/components/auth/session-state";

/**
 * Calls `onSignedOut` when the session has ended somewhere else (another tab signed out, or it
 * expired) while this page, which shows private data, sat open. It asks `fetchSessionState()`
 * when the tab becomes visible and when the window gets focus, never more than one request at
 * a time. Only `out` fires the callback: `unknown` (offline, a 5xx) and `in` change nothing, so
 * a flaky network never blanks the page. `enabled` is false while there is nothing to hide.
 */
export function useSignedOutWatch(onSignedOut: () => void, enabled: boolean): void {
  const callback = useRef(onSignedOut);
  useEffect(() => {
    callback.current = onSignedOut;
  });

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
          if (alive && s.state === "out") callback.current();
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
