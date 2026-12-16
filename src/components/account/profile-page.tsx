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
import { toast } from "@/components/feedback/toast";
import { TextField } from "@/components/form/text-field";
import { formatMobile } from "@/components/auth/phone";
import { ACCOUNT_COPY as C } from "./account-copy";
import { type ProfileView, fetchProfile, saveName } from "./account-api";
import { ProfileLoading } from "./profile-loading";
import { SignInPanel } from "./sign-in-panel";
import { useSignedOutWatch } from "./use-signed-out-watch";

type View =
  | { kind: "loading" }
  | { kind: "out" }
  | { kind: "failed" }
  | { kind: "in"; profile: ProfileView; userId: string | null };

const HEADING_ID = "profile-heading";
const NEXT = "/account";
/** The server's `PersonName` limit: typing stops there, so a long name never reads as a short one. */
const NAME_MAX = 80;

/** The session first, then (signed in only) the profile: a signed-out visitor never asks for it. */
async function readView(signal: AbortSignal): Promise<View> {
  const session = await fetchSessionState();
  if (session.state !== "in") return { kind: session.state === "out" ? "out" : "failed" };
  if (signal.aborted) return { kind: "loading" };
  const r = await fetchProfile(signal);
  if (r.ok) return { kind: "in", profile: r.profile, userId: session.id ?? null };
  return { kind: r.error === "unauthenticated" ? "out" : "failed" };
}

/** `+919876543210` as the prototype writes it, `+91 98765 43210`; anything else is shown as stored. */
function showMobile(value: string): string {
  return /^\+91\d{10}$/.test(value) ? formatMobile(value.slice(3)) : value;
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

function ChannelRows({ profile }: { profile: ProfileView }) {
  const rows = [
    { key: "mobile", label: C.mobile, channel: profile.phone, show: showMobile, mono: true },
    { key: "email", label: C.email, channel: profile.email, show: (v: string) => v, mono: false },
  ] as const;
  return (
    <section className="panel" aria-labelledby="ch-title">
      <div className="panel-head">
        <h3 className="h-title" id="ch-title">
          {C.channelsTitle}
        </h3>
      </div>
      <div className="rows">
        {rows.map((r) => (
          <div className="row" data-channel={r.key} key={r.key}>
            <div>
              <p className="row-label">{r.label}</p>
              <p className="row-value">
                <span className={r.mono && r.channel ? "mono" : undefined}>
                  {r.channel ? r.show(r.channel.value) : C.notAdded}
                </span>
                {r.channel ? <span className="tag tag--ok">{C.verified}</span> : null}
              </p>
            </div>
          </div>
        ))}
      </div>
      <p className="small muted">{C.channelsNote}</p>
    </section>
  );
}

export function ProfilePage() {
  const [view, setView] = useState<View>({ kind: "loading" });
  const reading = useRef<AbortController | null>(null);
  const shown = useRef<View["kind"]>("loading");
  const focusHeading = useRef(false);
  useEffect(() => {
    shown.current = view.kind;
  }, [view.kind]);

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
      setView(v);
    });
  }, []);

  const onSignedOut = useCallback(() => {
    reading.current?.abort();
    // A toast ("Profile saved") may still be in the live region: no personal text may stay.
    clearAnnouncement();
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

  return (
    <>
      <div className="tab-head">
        <h2 id={HEADING_ID} tabIndex={-1}>
          {C.profileTitle}
        </h2>
        <p>{C.profileSub}</p>
      </div>
      <NameForm
        key={view.userId ?? "user"}
        name={view.profile.name}
        onSaved={(profile) => {
          const savedFor = view.userId;
          // Only the user this form belongs to: a stale closure must not bring a profile back.
          setView((v) => (v.kind === "in" && v.userId === savedFor ? { ...v, profile } : v));
        }}
        onSignedOut={onSignedOut}
      />
      <ChannelRows profile={view.profile} />
    </>
  );
}
