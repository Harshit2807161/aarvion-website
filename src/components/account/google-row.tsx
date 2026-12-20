"use client";

import { useState } from "react";
import { StatusTag } from "@/components/base/badge";
import { Button } from "@/components/base/button.client";
import { LOGIN_COPY } from "@/components/auth/login-copy";
import { announce } from "@/components/feedback/live-region";
import { toast } from "@/components/feedback/toast";
import { disconnectGoogle } from "./account-api";
import { ACCOUNT_COPY as C } from "./account-copy";

/**
 * The account's Google row: connected or not, and Disconnect. Disconnect ends the account's other
 * sessions on the server; refused (409 `email_required`) while there is no verified email, so the
 * email code stays a way in. Signing out never touches Google.
 */
export function GoogleRow({
  connected,
  onDisconnected,
  onSignedOut,
}: {
  connected: boolean;
  onDisconnected(): void;
  onSignedOut(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function disconnect() {
    setBusy(true);
    setError(null);
    const r = await disconnectGoogle();
    setBusy(false);
    if (r.ok) {
      toast(C.googleGone);
      onDisconnected();
      return;
    }
    if (r.error === "unauthenticated") return onSignedOut();
    const message = r.error === "email_required" ? C.googleNeedsEmail : LOGIN_COPY.network;
    setError(message);
    announce(message);
  }

  return (
    <div className="row" data-channel="google">
      <div>
        <p className="row-label">{C.google}</p>
        <p className="row-value">
          {connected ? <StatusTag tone="ok">{C.googleOn}</StatusTag> : <span>{C.googleOff}</span>}
        </p>
        {error ? <p className="auth-alert">{error}</p> : null}
      </div>
      {connected ? (
        <Button
          variant="quiet"
          size="sm"
          busy={busy ? C.googleDisconnecting : false}
          onClick={() => void disconnect()}
        >
          {C.googleDisconnect}
        </Button>
      ) : null}
    </div>
  );
}
