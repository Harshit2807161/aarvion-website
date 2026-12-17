"use client";

/**
 * The /account/privacy body (prototype account.html `#panel-privacy`; the band, the rail and Sign
 * out are `AccountShell`'s): the marketing switch and what the customer agreed to. The data
 * download and the deletion request join it in the next part. It loads behind `PrivacyLoader`'s
 * leaf Suspense.
 *
 * Privacy rules, as on /account: it asks the session first and the profile only when someone is
 * signed in; a 401 shows the sign-in panel; `useSignedOutWatch` replaces the page (and clears the
 * live region) when the session ends or another user signs in. The body is keyed by the user id,
 * and the switch drops an answer that arrives after it unmounted, so a late change never shows or
 * toasts anything for the person who left. The retention notice itself lives on the legal privacy
 * page, which the consents box links.
 */
import Link from "next/link";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { SIGNED_IN_EVENT } from "@/components/auth/events";
import { LOGIN_COPY, waitText } from "@/components/auth/login-copy";
import { fetchSessionState } from "@/components/auth/session-state";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import { clearAnnouncement } from "@/components/feedback/live-region";
import { dismissToast, toast } from "@/components/feedback/toast";
import { ROUTES } from "@/config/routes";
import { formatIstDay, istDayOf } from "@/components/rx/rx-page-copy";
import { type ProfileView, fetchProfile, setMarketing } from "./account-api";
import { ACCOUNT_COPY as C } from "./account-copy";
import { ACCOUNT_ROUTES } from "./account-routes";
import { ProfileLoading } from "./profile-loading";
import { SignInPanel } from "./sign-in-panel";
import { useSignedOutWatch } from "./use-signed-out-watch";

type View =
  | { kind: "loading" }
  | { kind: "out" }
  | { kind: "failed" }
  | { kind: "in"; profile: ProfileView; userId: string | null };

const HEADING_ID = "privacy-heading";
const NEXT = ACCOUNT_ROUTES.privacy;

/** The session first, then (signed in only) the profile: a signed-out visitor never asks for it. */
async function readView(signal: AbortSignal): Promise<View> {
  const session = await fetchSessionState();
  if (session.state !== "in") return { kind: session.state === "out" ? "out" : "failed" };
  if (signal.aborted) return { kind: "loading" };
  const p = await fetchProfile(signal);
  if (p.ok) return { kind: "in", profile: p.profile, userId: session.id ?? null };
  return { kind: p.error === "unauthenticated" ? "out" : "failed" };
}

/** An ISO instant as the store words a day: "1 Dec 2026". */
const dayOf = (iso: string) => formatIstDay(istDayOf(iso));

function MessagesBox({
  profile,
  onProfile,
  onSignedOut,
}: {
  profile: ProfileView;
  onProfile: (profile: ProfileView) => void;
  onSignedOut: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const consents = profile.consents;

  async function flip() {
    if (!consents || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    const next = !consents.marketing.optedIn;
    const r = await setMarketing(next);
    sending.current = false;
    if (!alive.current) return;
    setBusy(false);
    if (r.ok) {
      onProfile(r.profile);
      toast((r.profile.consents?.marketing.optedIn ?? next) ? C.newsOn : C.newsOff);
      return;
    }
    if (r.error === "unauthenticated") return onSignedOut();
    if (r.error === "no_consent_record") return onProfile({ ...profile, consents: null });
    setError(
      r.error === "rate_limited"
        ? C.saveRateLimited(waitText(r.retryAfterSec))
        : LOGIN_COPY.network,
    );
  }

  return (
    <div className="box">
      <h3>
        <Icon name="mail" />
        {C.messagesTitle}
      </h3>
      {consents ? (
        <div className="switch-row">
          <p id="news-label">{C.newsLabel}</p>
          <button
            className="switch"
            type="button"
            role="switch"
            aria-checked={consents.marketing.optedIn}
            aria-labelledby="news-label"
            aria-disabled={busy || undefined}
            onClick={() => void flip()}
          />
        </div>
      ) : (
        <p>{C.notRecorded}</p>
      )}
      {error ? (
        <p className="note note--bad" role="alert">
          <Icon name="alert" size={22} />
          <span>{error}</span>
        </p>
      ) : null}
      <p className="small muted">{C.newsNote}</p>
    </div>
  );
}

function ConsentsBox({ profile }: { profile: ProfileView }) {
  const c = profile.consents;
  return (
    <div className="box">
      <h3>
        <Icon name="shield" />
        {C.agreedTitle}
      </h3>
      {c ? (
        <>
          <p>
            <Link href={ROUTES.legal.terms}>{C.termsLink}</Link>
            {" and "}
            <Link href={ROUTES.legal.privacy}>{C.policyLink}</Link>
            {C.termsTail(c.termsVersion, dayOf(c.termsAt))}
          </p>
          <p>{C.adultLine(dayOf(c.adultAt))}</p>
        </>
      ) : (
        <p>{C.notRecorded}</p>
      )}
    </div>
  );
}

export function PrivacyPage() {
  const [view, setView] = useState<View>({ kind: "loading" });
  const reading = useRef<AbortController | null>(null);
  const shown = useRef<View["kind"]>("loading");
  const focusHeading = useRef(false);
  useEffect(() => {
    shown.current = view.kind;
  }, [view.kind]);

  // After a sign-in that brings the page in place of the panel, focus goes to its heading.
  useEffect(() => {
    if (view.kind !== "in" || !focusHeading.current) return;
    focusHeading.current = false;
    document.getElementById(HEADING_ID)?.focus();
  }, [view.kind]);

  /** Reads again; a newer read replaces one in flight, and an unmount drops the answer. */
  const load = useCallback((afterSignIn = false) => {
    reading.current?.abort();
    const ctrl = new AbortController();
    reading.current = ctrl;
    void readView(ctrl.signal).then((v) => {
      if (ctrl.signal.aborted) return;
      // A failed re-read after a sign-in event keeps what is showing.
      if (v.kind === "failed" && shown.current === "in") return;
      if (afterSignIn && shown.current === "out" && v.kind === "in") focusHeading.current = true;
      setView(v);
    });
  }, []);

  const onSignedOut = useCallback(() => {
    reading.current?.abort();
    // A toast may still be in the live region: no account text may stay after sign-out.
    clearAnnouncement();
    dismissToast();
    setView({ kind: "out" });
  }, []);
  useSignedOutWatch(onSignedOut, view.kind === "in", view.kind === "in" ? view.userId : null);

  useEffect(() => {
    load();
    const onSignedIn = () => load(true);
    window.addEventListener(SIGNED_IN_EVENT, onSignedIn);
    return () => {
      window.removeEventListener(SIGNED_IN_EVENT, onSignedIn);
      reading.current?.abort();
    };
  }, [load]);

  const userId = view.kind === "in" ? view.userId : null;
  // Only the user these boxes belong to: a stale closure must not bring data back for another.
  const onProfile = useCallback(
    (profile: ProfileView) =>
      setView((v) => (v.kind === "in" && v.userId === userId ? { ...v, profile } : v)),
    [userId],
  );

  if (view.kind === "loading") return <ProfileLoading />;

  if (view.kind === "out") {
    return <SignInPanel next={NEXT} count="In" returnFocusId={HEADING_ID} />;
  }

  if (view.kind === "failed") {
    return (
      <div className="acct-msg">
        <p className="note note--bad">
          <Icon name="alert" size={22} />
          <span>{C.failed}</span>
        </p>
        <div>
          <Button
            variant="quiet"
            onClick={() => {
              setView({ kind: "loading" });
              load();
            }}
          >
            {C.retry}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <Fragment key={view.userId ?? "user"}>
      <div className="tab-head">
        <h2 id={HEADING_ID} tabIndex={-1}>
          {C.privacyTitle}
        </h2>
        <p>{C.privacySub}</p>
      </div>
      <div className="privacy">
        <MessagesBox profile={view.profile} onProfile={onProfile} onSignedOut={onSignedOut} />
        <ConsentsBox profile={view.profile} />
      </div>
    </Fragment>
  );
}
