"use client";

/**
 * The load, watch and switch code the account bodies share (Profile, Addresses, Privacy; RxPage and
 * OrderList keep their own, with the same rules). One place owns the privacy rules:
 * - The session first, and the page's own read only when someone is signed in, so a signed-out
 *   visitor never asks for personal data. A session with no user id fails closed (`failed`): the
 *   page could not tell a user switch from the same user.
 * - A newer read replaces one in flight; an unmount drops the answer. A failed re-read while the
 *   data shows keeps it.
 * - Another user's data read in place (a sign-in over the page) clears the live region and the toast
 *   first, so nothing said for the first person stays for the second.
 * - `useSignedOutWatch`: a session that ended elsewhere, or a different user, shows the sign-in
 *   panel; a page restored from the back/forward cache hides at once and reloads.
 * - Every failure is spoken, and Try again puts focus in the result (the heading, or the failure note),
 *   never on the page body. A 401 from something the person did (`signedOut`: a save, a channel,
 *   an address or a privacy action) puts focus on the panel's Sign in; the watch, which fires on a
 *   wake, moves no focus.
 * After a sign-in that brings the data in place of the panel, focus goes to the heading.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { SIGNED_IN_EVENT } from "@/components/auth/events";
import { fetchSessionState } from "@/components/auth/session-state";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import { announce, clearAnnouncement } from "@/components/feedback/live-region";
import { dismissToast } from "@/components/feedback/toast";
import { ACCOUNT_COPY as C } from "./account-copy";
import { SIGN_IN_ID } from "./sign-in-panel";
import { useSignedOutWatch } from "./use-signed-out-watch";

/** A page's own read: its data, or the API's error code (`unauthenticated` shows the panel). */
export type AccountRead<T> = { ok: true; data: T } | { ok: false; error: string };

export type AccountView<T> =
  | { kind: "loading" }
  | { kind: "out" }
  | { kind: "failed" }
  | { kind: "in"; data: T; userId: string };

async function readView<T>(
  read: (signal: AbortSignal) => Promise<AccountRead<T>>,
  signal: AbortSignal,
): Promise<AccountView<T>> {
  const session = await fetchSessionState();
  if (session.state !== "in") return { kind: session.state === "out" ? "out" : "failed" };
  if (!session.id) return { kind: "failed" };
  if (signal.aborted) return { kind: "loading" };
  const r = await read(signal);
  if (r.ok) return { kind: "in", data: r.data, userId: session.id };
  return { kind: r.error === "unauthenticated" ? "out" : "failed" };
}

/** Drops the account text a person may have left in the live region or a toast. */
function forget() {
  clearAnnouncement();
  dismissToast();
}

export function useAccountView<T>(
  read: (signal: AbortSignal) => Promise<AccountRead<T>>,
  ids: { heading: string; failed: string },
) {
  const [view, setView] = useState<AccountView<T>>({ kind: "loading" });
  const reading = useRef<AbortController | null>(null);
  const shown = useRef<AccountView<T>>(view);
  const focusTo = useRef<string | null>(null);
  const reader = useRef(read);
  useEffect(() => {
    reader.current = read;
    shown.current = view;
  });

  useEffect(() => {
    if (view.kind === "failed") announce(C.failed);
    const id = focusTo.current;
    if (!id || view.kind === "loading") return;
    focusTo.current = null;
    document.getElementById(id)?.focus();
    if (view.kind !== "out") return;
    // A dialog that closed with the data (the deletion dialog) hands focus back after this effect:
    // take it once more, unless the person has already moved it somewhere.
    const t = setTimeout(() => {
      const at = document.activeElement;
      if (!at || at === document.body) document.getElementById(id)?.focus();
    });
    return () => clearTimeout(t);
  }, [view]);

  const { heading, failed } = ids;
  const load = useCallback(
    (afterSignIn = false, retry = false) => {
      reading.current?.abort();
      const ctrl = new AbortController();
      reading.current = ctrl;
      void readView(reader.current, ctrl.signal).then((v) => {
        if (ctrl.signal.aborted) return;
        const was = shown.current;
        if (v.kind === "failed" && was.kind === "in") return;
        if (afterSignIn && was.kind === "out" && v.kind === "in") focusTo.current = heading;
        if (retry)
          focusTo.current = v.kind === "in" ? heading : v.kind === "failed" ? failed : null;
        if (v.kind === "in" && was.kind === "in" && v.userId !== was.userId) forget();
        setView(v);
      });
    },
    [heading, failed],
  );

  const out = useCallback((focus: boolean) => {
    reading.current?.abort();
    forget();
    focusTo.current = focus ? SIGN_IN_ID : null;
    setView({ kind: "out" });
  }, []);
  /** A 401 from an action on the page: the panel shows, with focus on its Sign in. */
  const signedOut = useCallback(() => out(true), [out]);
  /** The watch: the session ended elsewhere, noticed on a wake. Focus stays where it is. */
  const watchedOut = useCallback(() => out(false), [out]);
  const hide = useCallback(() => {
    reading.current?.abort();
    forget();
    setView({ kind: "loading" });
  }, []);
  useSignedOutWatch(watchedOut, view.kind === "in", view.kind === "in" ? view.userId : null, hide);

  useEffect(() => {
    load();
    const onSignedIn = () => load(true);
    window.addEventListener(SIGNED_IN_EVENT, onSignedIn);
    return () => {
      window.removeEventListener(SIGNED_IN_EVENT, onSignedIn);
      reading.current?.abort();
    };
  }, [load]);

  /** Changes the data only while it is still `userId`'s: a stale closure never brings data back. */
  const update = useCallback(
    (userId: string, change: (data: T) => T) =>
      setView((v) => (v.kind === "in" && v.userId === userId ? { ...v, data: change(v.data) } : v)),
    [],
  );
  const retry = useCallback(() => {
    setView({ kind: "loading" });
    load(false, true);
  }, [load]);

  return { view, update, retry, signedOut };
}

/** The failed read: its note takes focus after Try again (`useAccountView` moves it there). */
export function AccountFailed({ id, onRetry }: { id: string; onRetry: () => void }) {
  return (
    <div className="acct-msg">
      <p className="note note--bad" id={id} tabIndex={-1}>
        <Icon name="alert" size={22} />
        <span>{C.failed}</span>
      </p>
      <div>
        <Button variant="quiet" onClick={onRetry}>
          {C.retry}
        </Button>
      </div>
    </div>
  );
}
