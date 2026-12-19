"use client";

import Link from "next/link";
import { type MouseEvent, type ReactNode, useEffect, useSyncExternalStore } from "react";
import { openLogin } from "@/components/auth/account-pill";
import { buttonClass } from "@/components/base/button-class";
import { EmptyState } from "@/components/shell/empty-state";
import { ROUTES } from "@/config/routes";
import { ACCOUNT_COPY } from "./account-copy";

/** The panel's Sign in link: focus goes here after a 401 from something the person did. */
export const SIGN_IN_ID = "acct-sign-in";

// How many sign-in panels are on screen: the account rail hides Sign out while one is (V2 m6).
let shown = 0;
const heard = new Set<() => void>();
const subscribe = (l: () => void) => (heard.add(l), () => void heard.delete(l));
const isOut = () => shown > 0;
const neverOut = () => false;

/** True while the page shows a signed-out panel, so nobody is signed in to sign out. */
export function useSignedOutPanelShown(): boolean {
  return useSyncExternalStore(subscribe, isOut, neverOut);
}

/**
 * The signed-out body of an account section: `EmptyState` with a real `/login?next=<next>` link.
 * A plain click opens the header's sign-in dialog instead (`openLogin(next)`, which returns focus
 * to `returnFocusId` when given); a modified or non-primary click keeps the link, so a new tab
 * still gets the login page. Each section words its own `title` and body; the stamp is a person
 * glyph unless a `count` is given. While it shows, `useSignedOutPanelShown()` is true.
 */
export function SignInPanel({
  next,
  count,
  title = ACCOUNT_COPY.signedOutTitle,
  returnFocusId,
  children,
}: {
  next: string;
  count?: string;
  title?: ReactNode;
  returnFocusId?: string;
  children?: ReactNode;
}) {
  useEffect(() => {
    shown++;
    heard.forEach((l) => l());
    return () => {
      shown--;
      heard.forEach((l) => l());
    };
  }, []);

  function onClick(e: MouseEvent<HTMLAnchorElement>) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    openLogin(next, returnFocusId ? { returnFocusId } : {});
  }

  return (
    <EmptyState
      count={count}
      icon={count ? undefined : "user"}
      title={title}
      actions={
        <Link
          id={SIGN_IN_ID}
          className={buttonClass()}
          href={`${ROUTES.login}?next=${encodeURIComponent(next)}`}
          onClick={onClick}
        >
          {ACCOUNT_COPY.signIn}
        </Link>
      }
    >
      {children}
    </EmptyState>
  );
}
