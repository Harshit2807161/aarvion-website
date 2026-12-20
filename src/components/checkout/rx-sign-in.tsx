"use client";

/**
 * Hosts the sign-in dialog for the prescription upload form. The form answers a 401 with
 * `openLogin(...)`, a window event that only the header's account pill listens for, and the
 * checkout layout mounts no pill (O14). Without this, an upload that finds the session gone
 * would say "Sign in to send your prescription" and show nothing. It is mounted only while the
 * upload form is, loads the dialog on the first request, and returns focus to the element the
 * form named (its Send button), as the pill does. It stays on the page after signing in (no
 * `next`), so the file the shopper chose is kept.
 */
import { type ComponentType, useEffect, useRef, useState } from "react";
import { LOGIN_EVENT } from "@/components/auth/account-pill";
import { loadLoginDialog } from "@/components/auth/load-login-dialog";
import type { LoginDialogProps } from "@/components/auth/login-dialog";

export function RxSignIn({
  smsOffered,
  googleOffered,
}: {
  smsOffered?: boolean;
  googleOffered?: boolean;
}) {
  const [Dialog, setDialog] = useState<ComponentType<LoginDialogProps> | null>(null);
  const [open, setOpen] = useState(false);
  const returnId = useRef<string | undefined>(undefined);
  const loading = useRef<Promise<ComponentType<LoginDialogProps>> | null>(null);
  const [returnTo] = useState(() => ({
    get current(): HTMLElement | null {
      return returnId.current ? document.getElementById(returnId.current) : null;
    },
  }));

  useEffect(() => {
    let live = true;
    const onRequest = (e: Event) => {
      returnId.current = (e as CustomEvent<{ returnFocusId?: string }>).detail?.returnFocusId;
      loading.current ??= loadLoginDialog();
      void loading.current.then((D) => {
        if (!live) return;
        setDialog(() => D);
        setOpen(true);
      });
    };
    window.addEventListener(LOGIN_EVENT, onRequest);
    return () => {
      live = false;
      window.removeEventListener(LOGIN_EVENT, onRequest);
    };
  }, []);

  return Dialog ? (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      returnFocusTo={returnTo}
      smsOffered={smsOffered}
      googleOffered={googleOffered}
    />
  ) : null;
}
