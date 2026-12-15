"use client";

import Link from "next/link";
import type { MouseEvent, ReactNode } from "react";
import { openLogin } from "@/components/auth/account-pill";
import { buttonClass } from "@/components/base/button-class";
import { EmptyState } from "@/components/shell/empty-state";
import { ROUTES } from "@/config/routes";
import { ACCOUNT_COPY } from "./account-copy";

/**
 * The signed-out body of an account section: `EmptyState` with a real `/login?next=<next>` link.
 * A plain click opens the header's sign-in dialog instead (`openLogin(next)`, which returns focus
 * to `returnFocusId` when given); a modified or non-primary click keeps the link, so a new tab
 * still gets the login page. Each section words its own `title` and body; `count` is the stamp.
 */
export function SignInPanel({
  next,
  count,
  title = ACCOUNT_COPY.signedOutTitle,
  returnFocusId,
  children,
}: {
  next: string;
  count: string;
  title?: ReactNode;
  returnFocusId?: string;
  children?: ReactNode;
}) {
  function onClick(e: MouseEvent<HTMLAnchorElement>) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    openLogin(next, returnFocusId ? { returnFocusId } : {});
  }

  return (
    <EmptyState
      count={count}
      title={title}
      actions={
        <Link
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
