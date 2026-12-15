"use client";

/**
 * Sign out, as the prototype draws it on account.html (`button.btn.btn-quiet`, the `out` icon).
 * It disables itself while the request is out, then leaves for the home page with a full load so
 * no signed-in state survives in the page. A failure keeps the page and says so in a toast.
 * Placed once, under the account rail (`AccountShell`); not in the header, so the first-load
 * budgets do not move.
 */
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/base/button.client";
import { toast } from "@/components/feedback/toast";
import { ROUTES } from "@/config/routes";
import { signOut } from "./api";
import { LOGIN_COPY } from "./login-copy";

export function SignOutButton({ className }: { className?: string }) {
  const [busy, setBusy] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const failed = useRef(false);

  // A disabled button drops focus; after a failed sign-out it comes back to the button.
  useEffect(() => {
    if (!busy && failed.current) {
      failed.current = false;
      button.current?.focus();
    }
  }, [busy]);

  async function onClick() {
    setBusy(true);
    if ((await signOut()) === "ok") {
      window.location.assign(ROUTES.home);
      return;
    }
    failed.current = true;
    setBusy(false);
    toast(LOGIN_COPY.signOutFailed, { icon: "alert" });
  }

  return (
    <Button
      ref={button}
      variant="quiet"
      icon="out"
      className={className}
      disabled={busy}
      onClick={onClick}
    >
      {LOGIN_COPY.signOut}
    </Button>
  );
}
