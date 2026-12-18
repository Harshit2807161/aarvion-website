"use client";

/**
 * "Delete your account?" (prototype `#delete-dialog`) in the storefront's `Overlay` (a centred
 * dialog; a bottom sheet below 640px). Confirming only sends a REQUEST: the owner reviews it and
 * erases the account later, so nothing is deleted here and the dialog says so. A 429 or a failure
 * stays in the dialog (and Keep still closes it); after a 429, Request deletion is held
 * (`aria-disabled`) until `retryAfterSec` has passed; a 401 hands the page over to its sign-in panel.
 * A confirmed request closes the dialog after `onRequested` has put the status on the page, so
 * focus can return to that status (`returnFocusTo`). Everything after the request is dropped if
 * the dialog has gone (the session ended, or another user's page replaced this one).
 */
import { type RefObject, useEffect, useRef, useState } from "react";
import { waitText } from "@/components/auth/login-copy";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import { Overlay } from "@/components/overlay/overlay";
import { ACCOUNT_COPY as C } from "./account-copy";
import { requestDeletion } from "./account-api";

export function DeleteDialog({
  open,
  onOpenChange,
  returnFocusTo,
  onRequested,
  onSignedOut,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  returnFocusTo: RefObject<HTMLElement | null>;
  /** The request went through: read it again and show it. Resolves when it is on the page. */
  onRequested(): Promise<void>;
  onSignedOut(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // After a 429, Request deletion is held until the server's wait has passed (as the sign-in rows do).
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!held) return;
    const t = setTimeout(() => setHeld(false), heldMs.current);
    return () => clearTimeout(t);
  }, [held]);
  const heldMs = useRef(0);
  const sending = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  function close(next: boolean) {
    if (busy) return;
    if (!next) setError(null);
    onOpenChange(next);
  }

  async function confirm() {
    if (sending.current || held) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    const r = await requestDeletion();
    if (!alive.current) return;
    if (r.ok) {
      await onRequested();
      sending.current = false;
      if (!alive.current) return;
      setBusy(false);
      onOpenChange(false);
      return;
    }
    sending.current = false;
    setBusy(false);
    if (r.error === "unauthenticated") return onSignedOut();
    if (r.error === "rate_limited") {
      heldMs.current = (r.retryAfterSec ?? 60) * 1000;
      setHeld(true);
    }
    setError(
      r.error === "rate_limited" ? C.deleteLimited(waitText(r.retryAfterSec)) : C.deleteFailed,
    );
  }

  return (
    <Overlay
      open={open}
      onOpenChange={close}
      variant="dialog"
      title={C.deleteDialogTitle}
      closeLabel={C.deleteClose}
      returnFocusTo={returnFocusTo}
      describedBy="del-desc"
    >
      <div className="form">
        <p className="muted" id="del-desc">
          {C.deleteDialogBody}
        </p>
        {error ? (
          <p className="note note--bad" role="alert">
            <Icon name="alert" size={22} />
            <span>{error}</span>
          </p>
        ) : null}
        <div className="cstep-actions">
          <Button
            variant="danger"
            busy={busy ? C.deleting : false}
            aria-disabled={held ? true : undefined}
            onClick={() => void confirm()}
          >
            {C.deleteGo}
          </Button>
          <Button variant="quiet" onClick={() => close(false)}>
            {C.deleteKeep}
          </Button>
        </div>
      </div>
    </Overlay>
  );
}
