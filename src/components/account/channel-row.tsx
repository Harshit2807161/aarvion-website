"use client";

/**
 * One row of "Sign-in and updates" with its add or change flow (prototype account.html
 * `[data-channel]` and flows.js): the value and "Verified", a button that opens an inline form
 * under the row, the identifier step, then the code step. `ChannelRow` owns the flow; `ProfilePage`
 * owns the profile and gets the new one through `onChanged`.
 *
 * The server asks for a sign-in from the last 10 minutes before it adds or changes a channel
 * (403 `reauth_required`, on send or verify). The row then keeps what was typed, opens the header's
 * sign-in dialog (`openLogin("/account")`) and, once the SAME user signs in (`SIGNED_IN_EVENT`, then
 * the session's user id is compared with `userId`), sends the code itself. A different user
 * sending nothing keeps one person's number from being sent a code under another's session; with
 * no user id to compare, nothing is sent at all (it fails closed).
 *
 * A 429 names a wait (`retryAfterSec`): the matching action is refused until it has passed, and the
 * message counts down from the same one-second tick as the resend timer. A send wait holds back only
 * the number or address it came for; when a send wait and a verify wait both run, the newer shows. A 403 `staff_account` has
 * its own message and no way to try again (staff change their sign-in details elsewhere).
 *
 * Personal values (the typed number or email, the code, "We sent a code to <value>") live only in
 * this component. It stays mounted only while `ProfilePage` shows the profile, so a sign-out or a
 * user switch drops all of it, and every answer that arrives after it unmounted is ignored (no
 * toast, no announcement, no `onChanged`). A cancel while a request is in flight drops that answer
 * too, except a verify that succeeded: the account did change, so that one is still shown. Speech
 * goes through the page's single live region (`announce`, `toast`); this adds none.
 */
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { openLogin } from "@/components/auth/account-pill";
import { SIGNED_IN_EVENT } from "@/components/auth/events";
import { FALLBACK_LOCK_MS, LOGIN_COPY, mmss, waitText } from "@/components/auth/login-copy";
import { EMAIL_RE, MOBILE_RE, formatMobile, normMobile } from "@/components/auth/phone";
import { fetchSessionState } from "@/components/auth/session-state";
import { StatusTag } from "@/components/base/badge";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import { announce } from "@/components/feedback/live-region";
import { toast } from "@/components/feedback/toast";
import { OTP_LENGTH, OtpField, type OtpState } from "@/components/form/otp-field";
import { TextField } from "@/components/form/text-field";
import {
  type ChannelKind,
  type ProfileView,
  type SendChannelResult,
  sendChannelCode,
  verifyChannelCode,
} from "./account-api";
import { ACCOUNT_COPY as C } from "./account-copy";

const NEXT = "/account";
const RESEND_MS = 30_000;

type Step = "closed" | "id" | "code";
type Sent = { identifier: string; display: string; at: number };
type Wait = { identifier: string; until: number; at: number };

/** `+919876543210` as the prototype writes it, `+91 98765 43210`; anything else is shown as stored. */
function showMobile(value: string): string {
  return /^\+91\d{10}$/.test(value) ? formatMobile(value.slice(3)) : value;
}

export function ChannelRow({
  kind,
  value,
  userId,
  onChanged,
  onSignedOut,
  onOpenChange,
  yieldTo = false,
  smsOffered = true,
}: {
  kind: ChannelKind;
  /** The stored value (`+91XXXXXXXXXX` or the email), or null when the account has none. */
  value: string | null;
  /** The user the profile belongs to; a sign-in as anyone else sends nothing. */
  userId: string | null;
  onChanged: (profile: ProfileView) => void;
  /** A 401 from either call: the session is gone. */
  onSignedOut: () => void;
  /** Told when the form opens or closes, so the panel can keep one row open at a time. */
  onOpenChange?: (open: boolean) => void;
  /** The other row opened: close this form without taking focus. */
  yieldTo?: boolean;
  /** False while SMS is off: a failed email code must not suggest the mobile number. */
  smsOffered?: boolean;
}) {
  const mobile = kind === "mobile";
  const P = `ch-${kind}`;
  const [step, setStep] = useState<Step>("closed");
  const [idValue, setIdValue] = useState("");
  const [idError, setIdError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [codeMsg, setCodeMsg] = useState<string | null>(null);
  const [otpState, setOtpState] = useState<OtpState>("idle");
  const [busy, setBusy] = useState<"send" | "verify" | "resend" | null>(null);
  const [sent, setSent] = useState<Sent | null>(null);
  const [idNote, setIdNote] = useState<string | null>(null);
  const [staff, setStaff] = useState(false);
  // The waits the server named, kept apart because the server limits them apart: asking for a code
  // (`sendWait`, for the number or address it was named for: another one may still be sent), and
  // checking one (`verifyBlock`; `locked` after too many wrong codes, a per-user cap for a day, so
  // it also blocks asking for a new code until then). They survive a Cancel: they are times, not
  // timers. `at` is when each started, so the newer one is the one shown.
  const [sendWait, setSendWait] = useState<Wait | null>(null);
  const [verifyBlock, setVerifyBlock] = useState<{
    until: number;
    at: number;
    locked: boolean;
  } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  /** The send wait for `identifier`, while it lasts. */
  const sendWaitFor = (identifier: string | null | undefined) =>
    sendWait && identifier === sendWait.identifier && now < sendWait.until ? sendWait : null;
  const activeVerify = verifyBlock && now < verifyBlock.until ? verifyBlock : null;

  const alive = useRef(true);
  const gen = useRef(0);
  // The id of the request in flight (null when none): a Cancel drops it, and an answer that is not
  // the latest never unlocks the guard of a newer request.
  const working = useRef<number | null>(null);
  const requests = useRef(0);
  const rejected = useRef<string | null>(null);
  const reauth = useRef<{ identifier: string; display: string } | null>(null);
  const focusNext = useRef<"id" | "otp" | "msg" | "button" | null>(null);
  const lockedUntil = verifyBlock?.locked ? verifyBlock.until : null;
  const live = useRef({
    onChanged,
    onSignedOut,
    onOpenChange,
    userId,
    sendWait,
    lockedUntil,
    staff,
  });
  useEffect(() => {
    live.current = { onChanged, onSignedOut, onOpenChange, userId, sendWait, lockedUntil, staff };
  });
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    const id =
      target === "id"
        ? `${P}-in`
        : target === "otp"
          ? `${P}-otp`
          : target === "msg"
            ? `${P}-err`
            : `${P}-open`;
    document.getElementById(id)?.focus();
  });

  // One tick drives the resend countdown and any wait the server named.
  // It stops by itself once the code step is left and every wait has passed.
  const ticking =
    step === "code" || (sendWait !== null && now < sendWait.until) || activeVerify !== null;
  useEffect(() => {
    if (!ticking) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking]);

  function collapse(quiet = false) {
    gen.current++;
    reauth.current = null;
    rejected.current = null;
    setStep("closed");
    setIdValue("");
    setIdError(null);
    setCode("");
    setCodeMsg(null);
    setOtpState("idle");
    setBusy(null);
    setSent(null);
    working.current = null;
    setIdNote(null);
    if (!quiet) focusNext.current = "button";
  }

  const expanded = step !== "closed";
  useEffect(() => {
    live.current.onOpenChange?.(expanded);
  }, [expanded]);
  useEffect(() => {
    // Closing in answer to the other row opening is a reaction to a prop, so it is an effect.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (yieldTo && step !== "closed") collapse(true);
  }, [yieldTo]); // eslint-disable-line react-hooks/exhaustive-deps

  function open() {
    gen.current++;
    setStep("id");
    setIdError(null);
    focusNext.current = "id";
  }

  /** What the identifier field holds as the number or address to send, or why it cannot be. */
  function readIdentifier(): { identifier: string; display: string } | { error: string } {
    const raw = idValue.trim();
    if (mobile) {
      if (!raw) return { error: C.mobileRequired };
      const digits = normMobile(raw);
      return MOBILE_RE.test(digits)
        ? { identifier: digits, display: formatMobile(digits) }
        : { error: LOGIN_COPY.mobileInvalid };
    }
    if (!raw) return { error: LOGIN_COPY.emailRequired };
    return EMAIL_RE.test(raw)
      ? { identifier: raw.toLowerCase(), display: raw.toLowerCase() }
      : { error: LOGIN_COPY.emailInvalid };
  }

  // The send wait for what the field holds now: editing it to another number or address lifts it.
  const typed = readIdentifier();
  const idSend = sendWaitFor("error" in typed ? null : typed.identifier);

  function sendFailure(r: Extract<SendChannelResult, { ok: false }>): string {
    switch (r.error) {
      case "invalid_identifier":
        return mobile ? LOGIN_COPY.mobileInvalid : LOGIN_COPY.emailInvalid;
      case "unchanged":
        return mobile ? C.unchangedMobile : C.unchangedEmail;
      case "rate_limited":
      case "resend_cooldown":
        return LOGIN_COPY.rateLimited(waitText(r.retryAfterSec));
      case "delivery_failed":
        return smsOffered
          ? LOGIN_COPY.deliveryFailed(mobile ? "phone" : "email")
          : LOGIN_COPY.deliveryFailedEmailOnly;
      case "staff_account":
        return C.staffAccount;
      default:
        return LOGIN_COPY.network;
    }
  }

  /** The session is too old: keep what was typed, ask for a sign-in, and send once it is back. */
  function askToSignIn(target: { identifier: string; display: string }) {
    reauth.current = target;
    setStep("id");
    setIdError(null);
    setIdNote(C.reauth);
    setCodeMsg(null);
    focusNext.current = "id";
    openLogin(NEXT, { returnFocusId: `${P}-in` });
  }

  function startSend(secs: number, identifier: string) {
    const at = Date.now();
    setNow(at);
    setSendWait({ identifier, until: at + secs * 1000, at });
  }

  function startVerify(secs: number, locked: boolean) {
    const at = Date.now();
    setNow(at);
    setVerifyBlock({ until: at + secs * 1000, at, locked });
  }

  const send = useCallback(
    async (target: { identifier: string; display: string }, mode: "first" | "resend") => {
      const { sendWait: wait, lockedUntil: lock, staff: isStaff } = live.current;
      if (working.current !== null || isStaff) return;
      const held =
        wait !== null && wait.identifier === target.identifier && Date.now() < wait.until;
      // The wrong-code cap is per user for a day, so a new code would not be checked either.
      if (held || (lock !== null && Date.now() < lock)) return;
      const id = ++requests.current;
      working.current = id;
      const mine = gen.current;
      setBusy(mode === "resend" ? "resend" : "send");
      setIdError(null);
      const r = await sendChannelCode(kind, target.identifier);
      if (!alive.current) return;
      if (working.current === id) working.current = null;
      if (mine !== gen.current) return;
      setBusy(null);
      if (r.ok) {
        reauth.current = null;
        setIdNote(null);
        const at = Date.now();
        setSent({ ...target, at });
        setNow(at);
        setStep("code");
        setCode("");
        setCodeMsg(null);
        setOtpState("idle");
        rejected.current = null;
        focusNext.current = "otp";
        if (mode === "resend") toast(LOGIN_COPY.newCodeToast(target.display));
        else announce(C.sentAnnounce(target.display));
        return;
      }
      if (r.error === "unauthenticated") return live.current.onSignedOut();
      if (r.error === "reauth_required") return askToSignIn(target);
      if (r.error === "rate_limited" || r.error === "resend_cooldown") {
        const secs = r.retryAfterSec ?? FALLBACK_LOCK_MS / 1000;
        startSend(secs, target.identifier);
        if (mode === "first") {
          announce(LOGIN_COPY.rateLimited(waitText(secs)));
          setStep("id");
          focusNext.current = "id";
        } else {
          // The button that had focus is replaced by the message; the focus read is the announcement.
          focusNext.current = "msg";
        }
        return;
      }
      if (r.error === "staff_account") setStaff(true);
      const message = sendFailure(r);
      if (mode === "resend") {
        setCodeMsg(message);
        announce(message);
      } else {
        setStep("id");
        setIdError(message);
        focusNext.current = "id";
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the helpers read only kind and refs
    [kind],
  );

  // After a sign-in that answered a reauth_required, the same user gets the code without retyping.
  useEffect(() => {
    const onSignedIn = () => {
      const target = reauth.current;
      if (!target) return;
      void fetchSessionState().then((s) => {
        if (!alive.current || reauth.current !== target || s.state !== "in") return;
        const expected = live.current.userId;
        if (expected === null || s.id !== expected) return; // no id to compare: fail closed
        reauth.current = null;
        void send(target, "first");
      });
    };
    window.addEventListener(SIGNED_IN_EVENT, onSignedIn);
    return () => window.removeEventListener(SIGNED_IN_EVENT, onSignedIn);
  }, [send]);

  function submitId(e: FormEvent) {
    e.preventDefault();
    if (busy || staff || idSend !== null || activeVerify?.locked) return;
    const r = readIdentifier();
    if ("error" in r) {
      setIdError(r.error);
      return;
    }
    void send(r, "first");
  }

  function say(message: string, state: OtpState = "invalid") {
    setCodeMsg(message);
    setOtpState(state);
    announce(message);
  }

  async function verify(entered: string) {
    if (!sent || working.current !== null || staff) return;
    if (activeVerify) {
      if (verifyMsg) announce(verifyMsg);
      return;
    }
    if (entered.length < OTP_LENGTH) {
      say(LOGIN_COPY.incomplete);
      focusNext.current = "otp";
      return;
    }
    if (entered === rejected.current) {
      if (codeMsg) announce(codeMsg);
      return;
    }
    const id = ++requests.current;
    working.current = id;
    const mine = gen.current;
    setBusy("verify");
    const r = await verifyChannelCode(kind, sent.identifier, entered);
    if (!alive.current) return;
    if (working.current === id) working.current = null;
    if (r.ok) {
      // Even after a Cancel: the account did change, so say so and hand over the profile.
      gen.current++;
      setBusy(null);
      setStep("closed");
      setIdValue("");
      setCode("");
      setCodeMsg(null);
      setSent(null);
      focusNext.current = "button";
      const base =
        r.change === "changed"
          ? mobile
            ? C.toastMobileChanged
            : C.toastEmailChanged
          : mobile
            ? C.toastMobileAdded
            : C.toastEmailAdded;
      toast(r.change === "changed" ? `${base}.${C.signedOutElsewhere}` : base);
      live.current.onChanged(r.profile);
      return;
    }
    if (mine !== gen.current) return;
    setBusy(null);
    switch (r.error) {
      case "unauthenticated":
        return live.current.onSignedOut();
      case "reauth_required":
        return askToSignIn(sent);
      case "identifier_taken":
        setStep("id");
        setIdError(mobile ? C.takenMobile : C.takenEmail);
        focusNext.current = "id";
        return;
      case "invalid_code":
        rejected.current = entered;
        say(C.mismatch);
        focusNext.current = "otp";
        return;
      case "staff_account":
        setStaff(true);
        setStep("id");
        setIdError(C.staffAccount);
        focusNext.current = "id";
        return;
      case "too_many_attempts": {
        const secs = r.retryAfterSec ?? FALLBACK_LOCK_MS / 1000;
        startVerify(secs, true);
        // The field is disabled while locked: focus goes to the reason, and that read is the
        // announcement (a live-region copy would speak it twice).
        focusNext.current = "msg";
        return;
      }
      case "rate_limited": {
        const secs = r.retryAfterSec ?? FALLBACK_LOCK_MS / 1000;
        startVerify(secs, false);
        announce(LOGIN_COPY.verifyRateLimited(waitText(secs)));
        focusNext.current = "otp";
        return;
      }
      default:
        say(LOGIN_COPY.network);
        focusNext.current = "otp";
        return;
    }
  }

  const sendMsgFor = (w: Wait | null) =>
    w ? LOGIN_COPY.rateLimited(waitText(Math.ceil((w.until - now) / 1000))) : null;
  const verifyLeft = activeVerify ? Math.ceil((activeVerify.until - now) / 1000) : 0;
  const verifyMsg = !activeVerify
    ? null
    : activeVerify.locked
      ? LOGIN_COPY.lockedWait(waitText(verifyLeft))
      : LOGIN_COPY.verifyRateLimited(waitText(verifyLeft));
  const idErrorShown = staff
    ? C.staffAccount
    : (sendMsgFor(idSend) ?? (activeVerify?.locked ? verifyMsg : null) ?? idError);
  // Both waits can run on the code step: the newer one is shown (and was the one spoken).
  const codeSend = sendWaitFor(sent?.identifier);
  const sendNewer = codeSend !== null && (!activeVerify || codeSend.at > activeVerify.at);
  const codeMsgShown = (sendNewer ? sendMsgFor(codeSend) : verifyMsg) ?? codeMsg;
  const otpShown: OtpState = activeVerify?.locked ? "locked" : activeVerify ? "invalid" : otpState;
  const label = mobile ? C.mobile : C.email;
  const left = sent ? Math.max(0, Math.ceil((sent.at + RESEND_MS - now) / 1000)) : 0;
  const openLabel = value ? (
    <>
      {C.change}
      {mobile ? <span className="sr-only">{C.changeMobileSr}</span> : null}
    </>
  ) : mobile ? (
    C.addMobile
  ) : (
    C.addEmail
  );
  return (
    <div className="row" data-channel={kind}>
      <div>
        <p className="row-label">{label}</p>
        <p className="row-value">
          <span className={mobile && value ? "mono" : undefined}>
            {value ? (mobile ? showMobile(value) : value) : C.notAdded}
          </span>
          {value ? <StatusTag tone="ok">{C.verified}</StatusTag> : null}
        </p>
      </div>
      <button
        className="link"
        type="button"
        id={`${P}-open`}
        aria-expanded={expanded}
        aria-controls={P}
        onClick={() => (expanded ? collapse() : open())}
      >
        {openLabel}
      </button>
      <div
        className="row-more inline-otp"
        id={P}
        hidden={!expanded}
        onKeyDown={(e) => {
          if (e.key === "Escape" && expanded) {
            e.stopPropagation();
            collapse();
          }
        }}
      >
        {step === "id" ? (
          <form className="form" noValidate onSubmit={submitId}>
            <TextField
              id={`${P}-in`}
              label={mobile ? C.newMobileLabel : LOGIN_COPY.emailLabel}
              value={idValue}
              hint={idNote ?? undefined}
              error={idErrorShown}
              onChange={(e) => {
                setIdValue(e.target.value);
                setIdError(null);
              }}
              {...(mobile
                ? {
                    prefix: "+91",
                    mono: true,
                    type: "tel",
                    inputMode: "numeric" as const,
                    autoComplete: "tel-national",
                  }
                : {
                    type: "email",
                    inputMode: "email" as const,
                    autoComplete: "email",
                    autoCapitalize: "none",
                    spellCheck: false,
                    placeholder: LOGIN_COPY.emailPlaceholder,
                  })}
            />
            <div className="cstep-actions">
              <Button
                type="submit"
                variant="forest"
                busy={busy === "send" ? LOGIN_COPY.sending : false}
                aria-disabled={staff || idSend !== null || activeVerify?.locked ? true : undefined}
              >
                {LOGIN_COPY.send}
              </Button>
              <Button variant="quiet" onClick={() => collapse()}>
                {C.cancel}
              </Button>
            </div>
          </form>
        ) : null}
        {step === "code" && sent ? (
          <form
            className="form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void verify(code);
            }}
          >
            <div className="field">
              <label className="label" htmlFor={`${P}-otp`}>
                {C.codeSentTo} <b className="mono">{sent.display}</b>
              </label>
              <OtpField
                id={`${P}-otp`}
                value={code}
                state={otpShown}
                describedBy={codeMsgShown ? `${P}-err` : undefined}
                onChange={(v) => {
                  setCode(v);
                  if (otpState === "invalid") {
                    setOtpState("idle");
                    setCodeMsg(null);
                  }
                }}
                onComplete={(v) => void verify(v)}
              />
              {codeMsgShown ? (
                <p className="auth-alert" id={`${P}-err`} tabIndex={-1}>
                  <Icon name="alert" size={18} />
                  <span>{codeMsgShown}</span>
                </p>
              ) : null}
            </div>
            <div className="cstep-actions">
              <Button
                type="submit"
                variant="forest"
                busy={busy === "verify" ? C.verifying : false}
                aria-disabled={activeVerify ? true : undefined}
              >
                {C.verify}
              </Button>
              <Button variant="quiet" onClick={() => collapse()}>
                {C.cancel}
              </Button>
            </div>
            {left > 0 ? (
              <p className="resend-line">
                {LOGIN_COPY.resendIn} <span className="mono">{mmss(left)}</span>
              </p>
            ) : codeSend !== null || activeVerify?.locked ? null : (
              <div>
                <Button
                  variant="quiet"
                  size="sm"
                  busy={busy === "resend" ? LOGIN_COPY.sending : false}
                  onClick={() => void send(sent, "resend")}
                >
                  {LOGIN_COPY.resend}
                </Button>
              </div>
            )}
          </form>
        ) : null}
      </div>
    </div>
  );
}
