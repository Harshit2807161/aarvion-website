"use client";

/**
 * The checkout's "Upload new" panel: R6's `RxUploadForm`, loaded on first use through
 * `loadRxUploadForm` (never in a first-load chunk) and used as it is, so its resume, countdown and
 * focus return to Send stay. A failed chunk load says so, moves focus to the note and can be
 * retried; Try again moves focus to the loading line, since the pressed button goes away, and
 * on to the form's first control when it arrives (the line goes too).
 * `RxSignIn` answers the form's sign-in request, which this layout would otherwise drop.
 */
import { type ComponentType, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import { loadRxUploadForm } from "@/components/rx/load-rx-upload-form";
import type { RxUploadFormProps } from "@/components/rx/rx-upload-form";
import { CHECKOUT_COPY } from "./checkout-copy";
import { RxSignIn } from "./rx-sign-in";

const C = CHECKOUT_COPY.rx;

/**
 * The id of R6's first control (its "Choose a file" button, `RX_PICK_ID` in rx-file-picker.tsx).
 * Written out because importing it would pull the lazy picker into this chunk; a test pins it.
 */
export const FORM_FIRST_ID = "rx-pick";

/** The upload form, loaded on first use; a failed chunk load says so and can be retried. */
export function UploadPanel({
  onUploaded,
  onCancel,
  focusOnLoad = false,
  smsOffered,
  googleOffered,
}: RxUploadFormProps & {
  /** Passed to the sign-in dialog: false while SMS is off. */
  smsOffered?: boolean;
  googleOffered?: boolean;
  /** Focus the form's first control when it loads (it replaces a form whose Cancel had focus). */
  focusOnLoad?: boolean;
}) {
  const [Form, setForm] = useState<ComponentType<RxUploadFormProps> | null>(null);
  const [failed, setFailed] = useState(false);
  const note = useRef<HTMLParagraphElement>(null);
  const loadingLine = useRef<HTMLParagraphElement>(null);
  const retried = useRef(false);
  const load = useCallback(() => {
    void loadRxUploadForm().then(
      (F) => setForm(() => F),
      () => setFailed(true),
    );
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    if (failed) note.current?.focus();
    else if (retried.current) loadingLine.current?.focus();
  }, [failed]);
  useEffect(() => {
    if (!Form || !(retried.current || focusOnLoad)) return;
    retried.current = false;
    document.getElementById(FORM_FIRST_ID)?.focus();
    // Only when the form arrives: a later change of `focusOnLoad` must not move focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Form]);

  if (Form) {
    return (
      <>
        <Form onUploaded={onUploaded} onCancel={onCancel} />
        <RxSignIn smsOffered={smsOffered} googleOffered={googleOffered} />
      </>
    );
  }
  return failed ? (
    <div className="cstep-actions">
      <p className="note note--bad" ref={note} tabIndex={-1}>
        <Icon name="alert" size={22} />
        <span>{C.formFailed}</span>
      </p>
      <Button
        variant="quiet"
        onClick={() => {
          retried.current = true;
          setFailed(false);
          load();
        }}
      >
        {CHECKOUT_COPY.retry}
      </Button>
    </div>
  ) : (
    <p className="cstep-lede" aria-busy="true" ref={loadingLine} tabIndex={-1}>
      {C.formLoading}
    </p>
  );
}
