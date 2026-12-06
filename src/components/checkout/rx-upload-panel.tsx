"use client";

/**
 * The checkout's "Upload new" panel: R6's `RxUploadForm`, loaded on first use through
 * `loadRxUploadForm` (never in a first-load chunk) and used as it is, so its resume, countdown and
 * focus return to Send stay. A failed chunk load says so, moves focus to the note and can be
 * retried; Try again moves focus to the loading line, since the pressed button goes away.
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

/** The upload form, loaded on first use; a failed chunk load says so and can be retried. */
export function UploadPanel({ onUploaded, onCancel }: RxUploadFormProps) {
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

  if (Form) {
    return (
      <>
        <Form onUploaded={onUploaded} onCancel={onCancel} />
        <RxSignIn />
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
