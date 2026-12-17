"use client";

/**
 * The /account body (prototype account.html `#panel-profile`; the band, the rail and Sign out are
 * `AccountShell`'s): the name form and the read-only "Sign-in and updates" rows. It loads behind
 * `ProfileLoader`'s leaf Suspense, so none of it is in any page's first-load JS.
 *
 * It asks the session first and the profile only when someone is signed in (as RxPage does), so a
 * signed-out visitor never requests personal data and the page knows whose profile it shows. A 401
 * from the profile or a save shows the sign-in panel. While the profile shows, `useSignedOutWatch`
 * re-asks the session when the tab is shown again; a session that ended elsewhere, or a different
 * user, replaces the page (name, phone, email and the live region) with the sign-in panel. Any
 * sign-in (`SIGNED_IN_EVENT`) reads it again. Everything spoken goes through the page's single live
 * region (`toast`, `announce`); this adds none.
 */
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { SIGNED_IN_EVENT } from "@/components/auth/events";
import { waitText } from "@/components/auth/login-copy";
import { LOGIN_COPY } from "@/components/auth/login-copy";
import { fetchSessionState } from "@/components/auth/session-state";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import { clearAnnouncement } from "@/components/feedback/live-region";
import { dismissToast } from "@/components/feedback/toast";
import { toast } from "@/components/feedback/toast";
import { TextField } from "@/components/form/text-field";
import { ACCOUNT_COPY as C } from "./account-copy";
import { type ProfileView, fetchProfile, saveName } from "./account-api";
import { ChannelRow } from "./channel-row";
import { ProfileLoading } from "./profile-loading";
import { SignInPanel } from "./sign-in-panel";
import { useSignedOutWatch } from "./use-signed-out-watch";

type View =
  | { kind: "loading" }
  | { kind: "out" }
  | { kind: "failed" }
  | { kind: "in"; profile: ProfileView; userId: string };

const HEADING_ID = "profile-heading";
const NEXT = "/account";
/** The server's `PersonName` limit: typing stops there, so a long name never reads as a short one. */
const NAME_MAX = 80;

/** The session first, then (signed in only) the profile: a signed-out visitor never asks for it. */
async function readView(signal: AbortSignal): Promise<View> {
  const session = await fetchSessionState();
  if (session.state !== "in") return { kind: session.state === "out" ? "out" : "failed" };
  // Without the user's id the page could not tell a user switch from the same user, so it shows
  // nothing personal: the channel rows and the sign-out watch both need it.
  if (!session.id) return { kind: "failed" };
  if (signal.aborted) return { kind: "loading" };
  const r = await fetchProfile(signal);
  if (r.ok) return { kind: "in", profile: r.profile, userId: session.id };
  return { kind: r.error === "unauthenticated" ? "out" : "failed" };
}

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
}: {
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
        <ChannelRow
          kind="mobile"
          onOpenChange={track("mobile")}
          yieldTo={openRow === "email"}
          value={profile.phone?.value ?? null}
          userId={userId}
          onChanged={onChanged}
          onSignedOut={onSignedOut}
        />
        <ChannelRow
          kind="email"
          onOpenChange={track("email")}
          yieldTo={openRow === "mobile"}
          value={profile.email?.value ?? null}
          userId={userId}
          onChanged={onChanged}
          onSignedOut={onSignedOut}
        />
      </div>
      <p className="small muted">{C.channelsNote}</p>
    </section>
  );
}

export function ProfilePage() {
  const [view, setView] = useState<View>({ kind: "loading" });
  const reading = useRef<AbortController | null>(null);
  const shown = useRef<View["kind"]>("loading");
  /** Whose profile is on screen (null when none): a read for anyone else is a user switch. */
  const shownUser = useRef<string | null>(null);
  const focusHeading = useRef(false);
  useEffect(() => {
    shown.current = view.kind;
    shownUser.current = view.kind === "in" ? view.userId : null;
  }, [view]);

  // After a sign-in that brings the profile in place of the panel, focus goes to its heading: the
  // panel's Sign in is gone, so the dialog would otherwise return focus to the header pill.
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
      // Someone else signed in over this page: what was spoken for the first user ("We sent a code
      // to <their number>") must not stay in the live region.
      if (v.kind === "in" && shownUser.current !== null && v.userId !== shownUser.current) {
        clearAnnouncement();
        dismissToast();
      }
      setView(v);
    });
  }, []);

  const onSignedOut = useCallback(() => {
    reading.current?.abort();
    // A toast ("Profile saved") may still be in the live region: no personal text may stay.
    clearAnnouncement();
    dismissToast(); // a "New code sent to <value>" toast must not outlive the page's data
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

  // Only the user a form or row belongs to may change the profile: a stale closure must not bring a
  // profile back after a sign-out or a user change.
  const shownFor = view.userId;
  const applyProfile = (profile: ProfileView) =>
    setView((v) => (v.kind === "in" && v.userId === shownFor ? { ...v, profile } : v));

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
        name={view.profile.name}
        onSaved={applyProfile}
        onSignedOut={onSignedOut}
      />
      <ChannelRows
        key={`channels-${view.userId}`}
        profile={view.profile}
        userId={view.userId}
        onChanged={applyProfile}
        onSignedOut={onSignedOut}
      />
    </>
  );
}
