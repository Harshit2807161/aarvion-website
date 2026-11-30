"use client";

/**
 * The /account/prescriptions body (prototype account.html `#panel-prescriptions`, without the tab
 * rail): the shopper's prescriptions and the upload form. It loads behind `RxPageLoader`'s leaf
 * Suspense, so none of it is in any page's first-load JS.
 *
 * It asks the session first and calls the list API only when someone is signed in, so a signed-out
 * visitor never requests prescription data; a 401 from the list (an expired session) also shows the
 * sign-in panel. Sign in opens the header's dialog (`openLogin`); a modified click keeps the
 * /login link. Any sign-in (`SIGNED_IN_EVENT`, from the panel or the form's 401) re-reads the list.
 * The upload form loads on first open (`loadRxUploadForm`). Everything spoken goes through the
 * page's single live region (`announce()`); this adds none.
 */
import Link from "next/link";
import {
  type ComponentType,
  type MouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { openLogin } from "@/components/auth/account-pill";
import { SIGNED_IN_EVENT } from "@/components/auth/events";
import { fetchSessionState } from "@/components/auth/session-state";
import { buttonClass } from "@/components/base/button-class";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import { announce } from "@/components/feedback/live-region";
import { EmptyState } from "@/components/shell/empty-state";
import { ROUTES } from "@/config/routes";
import { loadRxUploadForm } from "./load-rx-upload-form";
import { listRx, type RxListItem } from "./rx-api";
import { RX_COPY } from "./rx-copy";
import { RX_PAGE_COPY as C } from "./rx-page-copy";
import { RxList } from "./rx-list";
import { RxLoading } from "./rx-page-loader";
import type { RxUploadFormProps } from "./rx-upload-form";

type View =
  { kind: "loading" } | { kind: "out" } | { kind: "failed" } | { kind: "in"; items: RxListItem[] };

const ID = { heading: "rx-heading", toggle: "rx-open", formTitle: "rx-form-title" } as const;
const LOGIN_HREF = `${ROUTES.login}?next=${encodeURIComponent(ROUTES.uploadRx)}`;

/** The session first, then (signed in only) the list: a signed-out visitor never asks for it. */
async function readView(signal: AbortSignal): Promise<View> {
  const session = await fetchSessionState();
  if (session.state !== "in") return { kind: session.state === "out" ? "out" : "failed" };
  if (signal.aborted) return { kind: "loading" };
  const r = await listRx(signal);
  if (r.ok) return { kind: "in", items: r.items };
  return { kind: r.error === "unauthenticated" ? "out" : "failed" };
}

/**
 * The empty list: `EmptyState`'s markup with the shared `.empty--compact` class (empty.css), drawn
 * here so `EmptyState`, which is first-load through error.tsx, carries no compact prop (review
 * ruling 5). rx-page.test.tsx checks it keeps EmptyState's class structure.
 */
export function RxEmptyList() {
  return (
    <div className="empty empty--compact">
      <div className="well--empty" aria-hidden="true">
        <span className="well-count dm">0</span>
      </div>
      <h3>{C.emptyTitle}</h3>
    </div>
  );
}

export function RxPage() {
  const [view, setView] = useState<View>({ kind: "loading" });
  const [open, setOpen] = useState(false);
  const [Form, setForm] = useState<ComponentType<RxUploadFormProps> | null>(null);
  const [formFailed, setFormFailed] = useState(false);
  const formLoading = useRef<Promise<void> | null>(null);
  const focusNext = useRef<string | null>(null);
  const reading = useRef<AbortController | null>(null);
  /** A re-read failed while the list was showing: the list (and an open form) stay, with a note. */
  const [reloadFailed, setReloadFailed] = useState(false);
  const shown = useRef<View["kind"]>("loading");
  useEffect(() => {
    shown.current = view.kind;
  }, [view.kind]);

  // Focus after the render that shows the target (the form's heading, or the toggle once closed).
  useEffect(() => {
    const id = focusNext.current;
    if (!id) return;
    focusNext.current = null;
    document.getElementById(id)?.focus();
  });

  /**
   * Reads again; a newer read replaces one in flight, and an unmount drops the answer. A failed
   * re-read while the list is showing keeps it, and an open form with its file and slot (M4). After
   * a sign-in that brings the list in place of the panel, focus goes to its heading (M2): the
   * panel's Sign in is gone, so the dialog would otherwise return focus to the header pill.
   */
  const load = useCallback((afterSignIn = false) => {
    reading.current?.abort();
    const ctrl = new AbortController();
    reading.current = ctrl;
    void readView(ctrl.signal).then((v) => {
      if (ctrl.signal.aborted) return;
      const was = shown.current;
      if (v.kind === "failed" && was === "in") {
        setReloadFailed(true);
        return;
      }
      setReloadFailed(false);
      if (afterSignIn && was === "out" && v.kind === "in") focusNext.current = ID.heading;
      setView(v);
    });
  }, []);

  useEffect(() => {
    load();
    const onSignedIn = () => load(true);
    window.addEventListener(SIGNED_IN_EVENT, onSignedIn);
    return () => {
      window.removeEventListener(SIGNED_IN_EVENT, onSignedIn);
      reading.current?.abort();
    };
  }, [load]);

  function openForm() {
    setOpen(true);
    setFormFailed(false);
    focusNext.current = ID.formTitle;
    // A failed chunk load is forgotten, so the next open tries again.
    formLoading.current ??= loadRxUploadForm().then(
      (F) => setForm(() => F),
      () => {
        formLoading.current = null;
        setFormFailed(true);
      },
    );
  }

  function closeForm() {
    setOpen(false);
    focusNext.current = ID.toggle;
  }

  function onUploaded(rx: RxListItem) {
    setView((v) =>
      v.kind === "in" ? { kind: "in", items: [rx, ...v.items.filter((i) => i.id !== rx.id)] } : v,
    );
    closeForm();
    // The form's own success note goes with it, so the outcome is spoken here.
    announce(RX_COPY.sentFor(rx.patientName));
  }

  function onSignIn(e: MouseEvent<HTMLAnchorElement>) {
    // A modified or non-primary click keeps the link's own meaning (a new tab of /login).
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    // The dialog returns focus to the list heading if it is there when the dialog closes; if the
    // list arrives later, the re-read focuses it (M2). Either order ends on the heading, never on the
    // header pill, whose focus return would otherwise run after a fast re-read.
    openLogin(ROUTES.uploadRx, { returnFocusId: ID.heading });
  }

  if (view.kind === "loading") return <RxLoading />;

  if (view.kind === "out") {
    return (
      <EmptyState
        count="Rx"
        title={C.signInTitle}
        actions={
          <Link className={buttonClass()} href={LOGIN_HREF} onClick={onSignIn}>
            {C.signIn}
          </Link>
        }
      >
        {C.signInBody}
      </EmptyState>
    );
  }

  if (view.kind === "failed") {
    return (
      <div className="rx-page">
        <p className="note note--bad">
          <Icon name="alert" size={22} />
          <span>{C.loadFailed}</span>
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
    <div className="rx-page">
      <div className="tab-head">
        <h2 id={ID.heading} tabIndex={-1}>
          {C.title}
        </h2>
        <Button
          id={ID.toggle}
          size="sm"
          icon="upload"
          aria-expanded={open}
          // Only while the form exists: a closed or still-loading form is no target (M3).
          aria-controls={open && Form ? "rx-form" : undefined}
          onClick={open ? closeForm : openForm}
        >
          {C.upload}
        </Button>
      </div>
      {open ? (
        <div className="rx-new">
          <h3 className="h-sub" id={ID.formTitle} tabIndex={-1}>
            {C.formTitle}
          </h3>
          {Form ? (
            <Form onUploaded={onUploaded} onCancel={closeForm} />
          ) : formFailed ? (
            <p className="note note--bad">
              <Icon name="alert" size={22} />
              <span>{RX_COPY.network}</span>
            </p>
          ) : null}
        </div>
      ) : null}
      {reloadFailed ? (
        <div className="grid gap-3">
          <p className="note note--bad">
            <Icon name="alert" size={22} />
            <span>{C.loadFailed}</span>
          </p>
          <div>
            <Button variant="quiet" onClick={() => load()}>
              {C.retry}
            </Button>
          </div>
        </div>
      ) : null}
      {view.items.length > 0 ? (
        <RxList items={view.items} onUploadAnother={openForm} />
      ) : (
        <RxEmptyList />
      )}
    </div>
  );
}
