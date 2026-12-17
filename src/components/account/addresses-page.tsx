"use client";

/**
 * The /account/addresses body (prototype account.html `#panel-addresses`; the band, the rail and
 * Sign out are `AccountShell`'s): the address book with add, edit, set as default and remove (with
 * Undo). It loads behind `AddressesLoader`'s leaf Suspense, so none of it is in any page's
 * first-load JS.
 *
 * It follows `ProfilePage`: the session first and the book only when someone is signed in; a 401
 * from any call shows the sign-in panel; `useSignedOutWatch` (compared on the loaded user id)
 * replaces the page, the live region and the toast with the panel when the session ends or another
 * user signs in. `Book` is keyed by that user id, so a different user never inherits an open form,
 * and an answer that arrives after it left the screen (sign-out, user switch, navigation) changes
 * nothing and says nothing: no toast, no announcement, no data.
 *
 * The form is the checkout's `AddressForm` (ruling R8): this page passes the save call (a PUT for
 * an edit), turns its "Address saved." off and speaks through one toast, and takes the refusals it
 * can word itself (a 404, a full book, a signed-out session) through `onRefused`. Focus: opening the
 * form focuses its title; saved, updated and set as default focus that card's Edit; Remove and
 * Cancel focus Add address.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { SIGNED_IN_EVENT } from "@/components/auth/events";
import { waitText } from "@/components/auth/login-copy";
import { formatMobile } from "@/components/auth/phone";
import { fetchSessionState } from "@/components/auth/session-state";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import { AddressForm } from "@/components/checkout/address-form";
import { clearAnnouncement } from "@/components/feedback/live-region";
import { dismissToast, toast } from "@/components/feedback/toast";
import type { AddressView } from "@/server/account/addresses";
import {
  addAddress,
  deleteAddress,
  listAddresses,
  setDefaultAddress,
  updateAddress,
} from "./account-api";
import { ACCOUNT_COPY as C } from "./account-copy";
import { ACCOUNT_ROUTES } from "./account-routes";
import { ProfileLoading } from "./profile-loading";
import { SignInPanel } from "./sign-in-panel";
import { useSignedOutWatch } from "./use-signed-out-watch";

type View =
  | { kind: "loading" }
  | { kind: "out" }
  | { kind: "failed" }
  | { kind: "in"; addresses: AddressView[]; userId: string | null };

const HEADING_ID = "addresses-heading";
const ADD_ID = "addr-add";
const FORM_ID = "co-form";
/** The most addresses a customer keeps (the server's limit). */
const MAX = 10;
const editId = (id: string) => `addr-edit-${id}`;

/** The session first, then (signed in only) the book: a signed-out visitor never asks for it. */
async function readView(signal: AbortSignal): Promise<View> {
  const session = await fetchSessionState();
  if (session.state !== "in") return { kind: session.state === "out" ? "out" : "failed" };
  if (signal.aborted) return { kind: "loading" };
  const r = await listAddresses(signal);
  if (r.ok) return { kind: "in", addresses: r.addresses, userId: session.id ?? null };
  return { kind: r.error === "unauthenticated" ? "out" : "failed" };
}

/** `null` is closed; `edit` is the address being edited, `null` for a new one. */
type FormState = { key: number; edit: AddressView | null } | null;
/** Focuses the first of `ids` that is on the page and not disabled; false when none is. */
function focusFirst(ids: string[]): boolean {
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el && !(el as HTMLButtonElement).disabled) {
      el.focus();
      return true;
    }
  }
  return false;
}

type Refusal = { error: string; retryAfterSec?: number };

function Book({
  addresses,
  onBook,
  onSignedOut,
}: {
  addresses: AddressView[];
  onBook: (addresses: AddressView[]) => void;
  onSignedOut: () => void;
}) {
  const [form, setForm] = useState<FormState>(null);
  const alive = useRef(true);
  const acting = useRef(false);
  const opened = useRef(0);
  // Where focus goes once the next render has drawn it (the element may not exist before then):
  // the first of these that is there and not disabled (Add address is disabled at 10), so focus
  // never falls to the body.
  const focusTo = useRef<string[] | null>(null);
  // Book answers are applied in the order they were asked: an older one that arrives late is dropped.
  const asked = useRef(0);
  const applied = useRef(0);
  const saveTicket = useRef(0);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // This book leaves on a sign-out, another user or navigation. A toast still up may say a
      // name, or offer an Undo that would have no page to show the card in: it goes with the book.
      dismissToast();
    };
  }, []);
  useEffect(() => {
    if (focusTo.current && focusFirst(focusTo.current)) focusTo.current = null;
  });

  /** Takes a place in the order of book answers; `apply` drops an answer older than one applied. */
  const ask = () => ++asked.current;
  function apply(ticket: number, addresses: AddressView[]) {
    if (ticket < applied.current) return;
    applied.current = ticket;
    onBook(addresses);
  }

  /** Reads the book again (a 404 says it changed elsewhere). */
  async function reload() {
    const ticket = ask();
    const r = await listAddresses();
    if (!alive.current) return;
    if (r.ok) apply(ticket, r.addresses);
    else if (r.error === "unauthenticated") onSignedOut();
  }

  function gone() {
    setForm(null);
    focusTo.current = [ADD_ID, HEADING_ID];
    toast(C.alreadyRemoved);
    void reload();
  }

  /** A failed action that is not a success: signed out, already gone, too often, or no connection. */
  function refused(r: Refusal) {
    if (r.error === "unauthenticated") return onSignedOut();
    if (r.error === "not_found") return gone();
    if (r.error === "rate_limited") return void toast(C.saveRateLimited(waitText(r.retryAfterSec)));
    toast(C.actionFailed);
  }

  function open(edit: AddressView | null) {
    opened.current += 1;
    setForm({ key: opened.current, edit });
  }

  async function makeDefault(a: AddressView) {
    if (acting.current) return;
    acting.current = true;
    const ticket = ask();
    const r = await setDefaultAddress(a.id);
    acting.current = false;
    if (!alive.current) return;
    if (!r.ok) return refused(r);
    apply(ticket, r.addresses);
    focusTo.current = [editId(a.id), HEADING_ID];
    toast(C.nowDefault(a.name));
  }

  async function remove(a: AddressView) {
    if (acting.current) return;
    acting.current = true;
    const ticket = ask();
    const r = await deleteAddress(a.id);
    acting.current = false;
    if (!alive.current) return;
    if (!r.ok) return refused(r);
    apply(ticket, r.addresses);
    setForm((f) => (f?.edit?.id === a.id ? null : f));
    focusTo.current = [ADD_ID, HEADING_ID];
    toast(C.addressRemoved, { action: C.undo, onAction: () => void undo(a) });
  }

  /** Puts a removed address back as a new one, with its fields and its old default flag. */
  async function undo(a: AddressView) {
    if (!alive.current) return;
    // Field by field: the route refuses a body with any field it does not name.
    const ticket = ask();
    const r = await addAddress({
      name: a.name,
      mobile: a.mobile,
      line1: a.line1,
      line2: a.line2,
      ...(a.landmark ? { landmark: a.landmark } : {}),
      pincode: a.pincode,
      city: a.city,
      state: a.state,
      makeDefault: a.isDefault,
    });
    if (!alive.current) return;
    if (r.ok) {
      apply(ticket, r.addresses);
      focusTo.current = [editId(r.address.id), ADD_ID, HEADING_ID];
      return void toast(C.addressSaved);
    }
    // The toast's Undo button has gone with the toast: focus must land somewhere.
    focusFirst([ADD_ID, HEADING_ID]);
    if (r.error === "address_limit") return void toast(C.undoFull);
    refused(r);
  }

  const editing = form?.edit ?? null;
  return (
    <>
      <div className="tab-head">
        <h2 id={HEADING_ID} tabIndex={-1}>
          {C.addresses}
        </h2>
        <Button
          id={ADD_ID}
          variant="forest"
          size="sm"
          icon="plus"
          aria-expanded={form !== null && form.edit === null}
          aria-controls={FORM_ID}
          disabled={addresses.length >= MAX}
          onClick={() => open(null)}
        >
          {C.addAddress}
        </Button>
        <p>
          <span className="mono">
            {addresses.length} of {MAX}
          </span>{" "}
          {C.addressesSaved}
        </p>
      </div>
      {form ? (
        <AddressForm
          key={form.key}
          initial={editing ?? undefined}
          title={editing ? C.addressEdit : C.addressNew}
          submitLabel={C.saveAddress}
          focusTitle
          announceSaved={false}
          submit={(input) => {
            saveTicket.current = ask();
            return editing ? updateAddress(editing.id, input) : addAddress(input);
          }}
          onSaved={(r) => {
            if (!alive.current) return;
            apply(saveTicket.current, r.addresses);
            setForm(null);
            focusTo.current = [editId(r.address.id), ADD_ID, HEADING_ID];
            toast(editing ? C.addressUpdated : C.addressSaved);
          }}
          onCancel={() => {
            setForm(null);
            focusTo.current = [...(editing ? [editId(editing.id)] : []), ADD_ID, HEADING_ID];
          }}
          onLimit={() => void reload()}
          onRefused={(error) => {
            // An answer for a page that is gone: drop it, with no note and no announcement.
            if (!alive.current) return true;
            if (error === "unauthenticated") onSignedOut();
            else if (error === "not_found") gone();
            else if (error === "address_limit") {
              // The form stays, with what was typed (as in the checkout); Add address is off now.
              toast(C.bookFull);
              void reload();
            } else return false;
            return true;
          }}
        />
      ) : null}
      {addresses.length === 0 ? (
        <p className="muted">{C.noAddresses}</p>
      ) : (
        <ul className="cards">
          {addresses.map((a) => (
            <li className={a.isDefault ? "card is-default" : "card"} key={a.id}>
              <p className="card-title">
                {a.name}
                {a.isDefault ? <span className="tag tag--ok">{C.defaultTag}</span> : null}
              </p>
              <address>
                {a.line1}, {a.line2}
                {a.landmark ? `, ${a.landmark}` : ""}
                <br />
                {a.city}, {a.state} <span className="mono">{a.pincode}</span>
                <br />
                <span className="mono">{formatMobile(a.mobile)}</span>
              </address>
              <div className="card-actions">
                <button id={editId(a.id)} className="link" type="button" onClick={() => open(a)}>
                  {C.edit}
                  <span className="sr-only">{C.editFor(a.name)}</span>
                </button>
                {a.isDefault ? null : (
                  <button className="link" type="button" onClick={() => void makeDefault(a)}>
                    {C.setDefault}
                    <span className="sr-only">{C.setDefaultFor(a.name)}</span>
                  </button>
                )}
                {a.isDefault && addresses.length > 1 ? null : (
                  <button
                    className="link link-danger"
                    type="button"
                    onClick={() => void remove(a)}
                  >
                    {C.remove}
                    <span className="sr-only">{C.removeFor(a.name)}</span>
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function AddressesPage() {
  const [view, setView] = useState<View>({ kind: "loading" });
  const reading = useRef<AbortController | null>(null);
  const shown = useRef<View["kind"]>("loading");
  const focusHeading = useRef(false);
  useEffect(() => {
    shown.current = view.kind;
  }, [view.kind]);

  // After a sign-in that brings the book in place of the panel, focus goes to its heading: the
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
    // An announcement may still hold a name or an address: none may stay. (The toast leaves with
    // `Book`, which unmounts here.)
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
    return <SignInPanel next={ACCOUNT_ROUTES.addresses} count="In" returnFocusId={HEADING_ID} />;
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

  const loadedFor = view.userId;
  return (
    <Book
      key={loadedFor ?? "user"}
      addresses={view.addresses}
      onBook={(addresses) =>
        // Only the user this book belongs to: a stale closure must not bring addresses back.
        setView((v) => (v.kind === "in" && v.userId === loadedFor ? { ...v, addresses } : v))
      }
      onSignedOut={onSignedOut}
    />
  );
}
