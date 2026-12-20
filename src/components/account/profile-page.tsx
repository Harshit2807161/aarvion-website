"use client";

/**
 * The /account body (prototype account.html `#panel-profile`; the band, the rail and Sign out are
 * `AccountShell`'s): the name form and the read-only "Sign-in and updates" rows. It loads behind
 * `ProfileLoader`'s leaf Suspense, so none of it is in any page's first-load JS.
 *
 * Loading, the session watch, a user switch, a back/forward-cache restore and failures are
 * `useAccountView`'s (the session first, fail closed without a user id). A 401 from a save or a
 * channel call shows the sign-in panel. Everything spoken goes through the page's single live
 * region (`toast`, `announce`); this adds none.
 */
import { type FormEvent, useEffect, useRef, useState } from "react";
import { LOGIN_COPY, waitText } from "@/components/auth/login-copy";
import { Button } from "@/components/base/button.client";
import { toast } from "@/components/feedback/toast";
import { TextField } from "@/components/form/text-field";
import { GoogleRow } from "./google-row";
import { ACCOUNT_COPY as C } from "./account-copy";
import { type ProfileView, fetchProfile, saveName } from "./account-api";
import { ChannelRow } from "./channel-row";
import { ProfileLoading } from "./profile-loading";
import { SignInPanel } from "./sign-in-panel";
import { AccountFailed, type AccountRead, useAccountView } from "./use-account-view";

const HEADING_ID = "profile-heading";
const NEXT = "/account";
/** The server's `PersonName` limit: typing stops there, so a long name never reads as a short one. */
const NAME_MAX = 80;

const IDS = { heading: HEADING_ID, failed: "profile-failed" };

const readProfile = async (signal: AbortSignal): Promise<AccountRead<ProfileView>> => {
  const r = await fetchProfile(signal);
  return r.ok ? { ok: true, data: r.profile } : r;
};

function NameForm({
  name,
  onSaved,
  onSignedOut,
}: {
  name: string | null;
  onSaved: (profile: ProfileView) => void;
  onSignedOut: () => void;
}) {
  const [value, setValue] = useState(name ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  // A save answered after this form left the screen (the watch signed the page out, or another
  // user's profile replaced it) must change nothing and say nothing.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (sending.current) return;
    const trimmed = value.trim();
    if (!trimmed) {
      setError(C.nameRequired);
      return;
    }
    sending.current = true;
    setBusy(true);
    setError(null);
    const r = await saveName(trimmed);
    sending.current = false;
    if (!alive.current) return;
    setBusy(false);
    if (r.ok) {
      setValue(r.profile.name ?? trimmed);
      onSaved(r.profile);
      toast(C.saved);
      return;
    }
    if (r.error === "unauthenticated") return onSignedOut();
    setError(
      r.error === "invalid_request"
        ? C.nameInvalid
        : r.error === "rate_limited"
          ? C.saveRateLimited(waitText(r.retryAfterSec))
          : LOGIN_COPY.network,
    );
  }

  return (
    <form className="form acct-form" noValidate onSubmit={(e) => void submit(e)}>
      <TextField
        id="pf-name"
        label={C.nameLabel}
        name="name"
        autoComplete="name"
        maxLength={NAME_MAX}
        value={value}
        error={error}
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
        }}
      />
      <div>
        <Button type="submit" variant="forest" busy={busy ? C.saving : false}>
          {C.saveChanges}
        </Button>
      </div>
    </form>
  );
}

function ChannelRows({
  profile,
  userId,
  onChanged,
  onSignedOut,
  smsOffered,
  googleOffered,
}: {
  smsOffered: boolean;
  googleOffered: boolean;
  profile: ProfileView;
  userId: string;
  onChanged: (profile: ProfileView) => void;
  onSignedOut: () => void;
}) {
  // One row open at a time: opening one closes the other (two one-time-code fields at once would let
  // the keyboard's autofill fill the wrong one).
  const [openRow, setOpenRow] = useState<"mobile" | "email" | null>(null);
  const track = (kind: "mobile" | "email") => (open: boolean) =>
    setOpenRow((cur) => (open ? kind : cur === kind ? null : cur));
  return (
    <section className="panel" aria-labelledby="ch-title">
      <div className="panel-head">
        <h3 className="h-title" id="ch-title">
          {C.channelsTitle}
        </h3>
      </div>
      <div className="rows">
        {smsOffered ? (
          <ChannelRow
            kind="mobile"
            onOpenChange={track("mobile")}
            yieldTo={openRow === "email"}
            value={profile.phone?.value ?? null}
            userId={userId}
            onChanged={onChanged}
            onSignedOut={onSignedOut}
          />
        ) : null}
        <ChannelRow
          kind="email"
          onOpenChange={track("email")}
          yieldTo={openRow === "mobile"}
          value={profile.email?.value ?? null}
          smsOffered={smsOffered}
          userId={userId}
          onChanged={onChanged}
          onSignedOut={onSignedOut}
        />
        {googleOffered || profile.google ? (
          <GoogleRow
            connected={profile.google}
            email={profile.email?.value ?? null}
            onDisconnected={() => onChanged({ ...profile, google: false })}
            onSignedOut={onSignedOut}
          />
        ) : null}
      </div>
      <p className="small muted">
        {smsOffered ? C.channelsNote : profile.email ? C.channelsNoteEmail : C.channelsNoteAddEmail}
      </p>
    </section>
  );
}

/** `smsOffered` false (SMS is off): no mobile row, since a phone can neither sign in nor be added. */
export function ProfilePage({
  smsOffered = true,
  googleOffered = false,
}: {
  smsOffered?: boolean;
  googleOffered?: boolean;
}) {
  const { view, update, retry, signedOut } = useAccountView(readProfile, IDS);

  if (view.kind === "loading") return <ProfileLoading />;
  if (view.kind === "out") return <SignInPanel next={NEXT} returnFocusId={HEADING_ID} />;
  if (view.kind === "failed") return <AccountFailed id={IDS.failed} onRetry={retry} />;

  // Only the user a form or row belongs to may change the profile: a stale closure must not bring a
  // profile back after a sign-out or a user change.
  const shownFor = view.userId;
  const applyProfile = (profile: ProfileView) => update(shownFor, () => profile);

  return (
    <>
      <div className="tab-head">
        <h2 id={HEADING_ID} tabIndex={-1}>
          {C.profileTitle}
        </h2>
        <p>{C.profileSub}</p>
      </div>
      <NameForm
        key={`name-${view.userId}`}
        name={view.data.name}
        onSaved={applyProfile}
        onSignedOut={signedOut}
      />
      <ChannelRows
        key={`channels-${view.userId}`}
        profile={view.data}
        userId={view.userId}
        onChanged={applyProfile}
        smsOffered={smsOffered}
        googleOffered={googleOffered}
        onSignedOut={signedOut}
      />
    </>
  );
}
