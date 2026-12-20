"use client";

/**
 * The /account/privacy body (prototype account.html `#panel-privacy`; the band, the rail and Sign
 * out are `AccountShell`'s): the marketing switch, what the customer agreed to, the data download
 * and the deletion request. It loads behind `PrivacyLoader`'s leaf Suspense.
 *
 * Privacy rules, as on /account (`useAccountView`): the session first, and the profile and the
 * deletion request only when someone is signed in; a 401 from any call shows the sign-in panel; the
 * watch replaces the page (and clears the live region and the toast) when the session ends or
 * another user signs in, and hides it on a back/forward-cache restore. The body is keyed by the user id, and every box drops an answer that
 * arrives after it unmounted, so a late switch change, a late file or a late deletion request
 * never shows, toasts or saves anything for the person who left.
 *
 * Deletion is a request, not an action: the owner reviews it (and may refuse it). The page shows
 * the request's status from `GET`; the server has no way to withdraw a request, so there is no
 * cancel. A refusal for an open order lets the customer ask again; any other refusal says to
 * contact us. The retention notice itself lives on the legal privacy page, which the consents box links.
 */
import Link from "next/link";
import { Fragment, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LOGIN_COPY, waitText } from "@/components/auth/login-copy";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import { toast } from "@/components/feedback/toast";
import { ROUTES } from "@/config/routes";
import { formatIstDay, istDayOf } from "@/components/rx/rx-page-copy";
import {
  type DeletionRequestView,
  type ProfileView,
  downloadExport,
  fetchProfile,
  getDeletionRequest,
  setMarketing,
} from "./account-api";
import { ACCOUNT_COPY as C } from "./account-copy";
import { ACCOUNT_ROUTES } from "./account-routes";
import { DeleteDialog } from "./delete-dialog";
import { ProfileLoading } from "./profile-loading";
import { SignInPanel } from "./sign-in-panel";
import { AccountFailed, type AccountRead, useAccountView } from "./use-account-view";

// The prototype's download and trash glyphs, drawn here and not in `Icon`: that set is first-load code
// (the home and product budgets), and these two are used only on this lazy page.
const DOWNLOAD = ["M12 4.5V15M7.5 10.5 12 15l4.5-4.5", "M5 19.5h14"];
const TRASH = [
  "M4.5 7h15M9.5 7V5.2c0-.4.3-.7.7-.7h3.6c.4 0 .7.3.7.7V7M6.5 7l.8 11.3c.1.9.8 1.7 1.8 1.7h5.8c.9 0 1.7-.8 1.8-1.7L17.5 7",
];

function BoxIcon({ d }: { d: string[] }) {
  return (
    <svg
      className="i"
      width={20}
      height={20}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      {d.map((p) => (
        <path key={p} d={p} />
      ))}
    </svg>
  );
}

const HEADING_ID = "privacy-heading";
const NEXT = ACCOUNT_ROUTES.privacy;

type Privacy = { profile: ProfileView; request: DeletionRequestView | null };
const IDS = { heading: HEADING_ID, failed: "privacy-failed" };

/** The profile and the deletion request together (after `useAccountView`'s session read). */
async function readPrivacy(signal: AbortSignal): Promise<AccountRead<Privacy>> {
  const [p, d] = await Promise.all([fetchProfile(signal), getDeletionRequest(signal)]);
  if (p.ok && d.ok) return { ok: true, data: { profile: p.profile, request: d.request } };
  const out = (!p.ok && p.error === "unauthenticated") || (!d.ok && d.error === "unauthenticated");
  return { ok: false, error: out ? "unauthenticated" : "failed" };
}

/** An ISO instant as the store words a day: "1 Dec 2026". */
const dayOf = (iso: string) => formatIstDay(istDayOf(iso));

function MessagesBox({
  profile,
  onProfile,
  onSignedOut,
  smsOffered,
}: {
  smsOffered: boolean;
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
          <p id="news-label">{smsOffered ? C.newsLabel : C.newsLabelEmail}</p>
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

const REVOKE_AFTER_MS = 60_000;

/** Saves a file through a temporary object URL and a click on an `a[download]`. */
function saveFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  // The browser reads the blob after the click; a short delay can cut a large file off.
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
}

function ExportBox({ onSignedOut }: { onSignedOut: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  const alive = useRef(true);
  // The read in flight: cancelled when the box leaves (sign-out, another user), so the person's
  // whole export is not kept downloading into memory for nobody.
  const reading = useRef<AbortController | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      reading.current?.abort();
    };
  }, []);

  async function download() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    const ctrl = new AbortController();
    reading.current = ctrl;
    const r = await downloadExport(ctrl.signal);
    reading.current = null;
    sending.current = false;
    // The session ended or another user came while the file was prepared: it is not saved.
    if (!alive.current) return;
    setBusy(false);
    if (r.ok) {
      saveFile(r.blob, r.filename);
      toast(C.exportReady);
      return;
    }
    if (r.error === "unauthenticated") return onSignedOut();
    setError(
      r.error === "rate_limited"
        ? C.exportLimited(waitText(r.retryAfterSec))
        : r.error === "export_too_large"
          ? C.exportTooLarge
          : C.exportFailed,
    );
  }

  return (
    <div className="box">
      <h3>
        <BoxIcon d={DOWNLOAD} />
        {C.exportTitle}
      </h3>
      <p>{C.exportBody}</p>
      <Button variant="quiet" busy={busy ? C.exporting : false} onClick={() => void download()}>
        {C.exportButton}
      </Button>
      {error ? (
        <p className="note note--bad" role="alert">
          <Icon name="alert" size={22} />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  );
}

function DeleteBox({
  request,
  onRequest,
  onSignedOut,
}: {
  request: DeletionRequestView | null;
  onRequest: (request: DeletionRequestView) => void;
  onSignedOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // Focus returns to the status once the request shows (the button is gone by then), else to the button.
  const returnTo = useMemo<RefObject<HTMLElement | null>>(
    () => ({
      get current() {
        return statusRef.current ?? buttonRef.current;
      },
    }),
    [],
  );

  const onRequested = useCallback(async () => {
    // Read back once more if the first read fails, so the day shown is the server's.
    let r = await getDeletionRequest();
    if (!alive.current) return;
    if (!r.ok) r = await getDeletionRequest();
    if (!alive.current) return;
    if (r.ok && r.request?.status === "open") return onRequest(r.request);
    // The request went through but could not be read back twice: show it as asked just now, by
    // this device's clock (only the day is shown).
    onRequest({
      id: "",
      status: "open",
      reason: null,
      createdAt: new Date().toISOString(),
      closedAt: null,
    });
  }, [onRequest]);

  const refused = request?.status === "refused";
  const ordersOpen = refused && request.reason === "open_orders";
  const contactUs = refused && !ordersOpen;
  const showButton = request?.status !== "open" && !contactUs;

  return (
    <div className="box">
      <h3>
        <BoxIcon d={TRASH} />
        {C.deleteTitle}
      </h3>
      <p>{C.deleteBody}</p>
      {request?.status === "open" ? (
        <p className="field-ok" tabIndex={-1} ref={statusRef}>
          <Icon name="check" />
          {C.deleteStatus(dayOf(request.createdAt))}
        </p>
      ) : null}
      {ordersOpen ? (
        <p className="note note--sand">
          <Icon name="info" size={22} />
          <span>{C.deleteRefusedOrders}</span>
        </p>
      ) : null}
      {contactUs ? (
        <p className="note note--sand">
          <Icon name="info" size={22} />
          <span>
            {C.deleteRefusedHead}
            <Link href={ROUTES.contact}>{C.deleteRefusedLink}</Link>
            {C.deleteRefusedTail}
          </span>
        </p>
      ) : null}
      {showButton ? (
        <Button
          variant="danger-quiet"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
          ref={buttonRef}
        >
          {C.deleteButton}
        </Button>
      ) : null}
      <DeleteDialog
        open={open}
        onOpenChange={setOpen}
        returnFocusTo={returnTo}
        onRequested={onRequested}
        onSignedOut={onSignedOut}
      />
    </div>
  );
}

export function PrivacyPage({ smsOffered = true }: { smsOffered?: boolean }) {
  const { view, update, retry, signedOut } = useAccountView(readPrivacy, IDS);

  const userId = view.kind === "in" ? view.userId : null;
  // Only the user these boxes belong to: a stale closure must not bring data back for another.
  const onProfile = useCallback(
    (profile: ProfileView) => {
      if (userId) update(userId, (d) => ({ ...d, profile }));
    },
    [update, userId],
  );
  const onRequest = useCallback(
    (request: DeletionRequestView) => {
      if (userId) update(userId, (d) => ({ ...d, request }));
    },
    [update, userId],
  );

  if (view.kind === "loading") return <ProfileLoading />;
  if (view.kind === "out") return <SignInPanel next={NEXT} returnFocusId={HEADING_ID} />;
  if (view.kind === "failed") return <AccountFailed id={IDS.failed} onRetry={retry} />;

  return (
    <Fragment key={view.userId}>
      <div className="tab-head">
        <h2 id={HEADING_ID} tabIndex={-1}>
          {C.privacyTitle}
        </h2>
        <p>{C.privacySub}</p>
      </div>
      <div className="privacy">
        <MessagesBox
          profile={view.data.profile}
          onProfile={onProfile}
          onSignedOut={signedOut}
          smsOffered={smsOffered}
        />
        <ConsentsBox profile={view.data.profile} />
        <ExportBox onSignedOut={signedOut} />
        <DeleteBox request={view.data.request} onRequest={onRequest} onSignedOut={signedOut} />
      </div>
    </Fragment>
  );
}
