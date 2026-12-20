"use client";

/**
 * The checkout's prescription step body (prototype checkout.html section 2): the lede naming the
 * prescription medicines, a choice of where the prescription is (Saved, Upload new, Past order),
 * and "Use this prescription". The page owns the list and the choice: `onChosen(rxId)` says which
 * prescription the order uses (the API takes only the id, so a past order's prescription is its
 * `rx.id`), and `onUploaded(item)` hands the new prescription back so the page adds it to the list.
 *
 * Only the panel of the chosen mode is rendered, so nothing hidden can be tabbed to. A saved or
 * past prescription that is not usable is shown disabled with the reason (`RxOption`). The upload
 * form is R6's (`UploadPanel`). It adds nothing live here: an upload is spoken through
 * `announce()`. With nothing saved or past, the upload form is all there is.
 */
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/base/button.client";
import { announce } from "@/components/feedback/live-region";
import { Segmented } from "@/components/form/segmented";
import type { RxListItem } from "@/components/rx/rx-api";
import { formatIstDay, istDayOf } from "@/components/rx/rx-page-copy";
import type { CheckoutPastRx, CheckoutRxOption } from "@/server/orders/checkout";
import { CHECKOUT_COPY } from "./checkout-copy";
import { pickUsable, RxOption, rxOptionId, savedText } from "./rx-option";
import { UploadPanel } from "./rx-upload-panel";

const C = CHECKOUT_COPY.rx;

type Mode = "saved" | "upload" | "past";
const SAVED_PREFIX = "rx";
/** The segmented control's name; it also prefixes each mode radio's id (`rxmode-saved`). */
const MODE_NAME = "rxmode";

export function RxStep({
  rx,
  rxLines,
  chosenId = null,
  onChosen,
  onUploaded,
  smsOffered,
  googleOffered,
}: {
  rx: { saved: CheckoutRxOption[]; past: CheckoutPastRx[] };
  /** The cart lines that need a prescription (their names fill the lede). */
  rxLines: readonly { name: string }[];
  /** The prescription already chosen (coming back to this step). */
  chosenId?: string | null;
  onChosen(rxId: string): void;
  onUploaded(item: RxListItem): void;
  /** Passed to the upload form's sign-in dialog. */
  smsOffered?: boolean;
  googleOffered?: boolean;
}) {
  const { saved, past } = rx;
  const [mode, setMode] = useState<Mode>(saved.length > 0 ? "saved" : "upload");
  const [picked, setPicked] = useState<string | null>(chosenId);
  const [cancels, setCancels] = useState(0);
  /** The element id to focus after the next render (the control that had focus is gone). */
  const focusId = useRef<string | null>(null);

  const modes: Mode[] = [
    ...(saved.length > 0 ? (["saved"] as const) : []),
    "upload",
    ...(past.length > 0 ? (["past"] as const) : []),
  ];
  const active: Mode = modes.includes(mode) ? mode : "upload";

  // After the render that follows an upload or a Cancel, focus the saved prescription (the form
  // that had focus is gone). The page adds an uploaded item in that same render; if it did not,
  // the target is dropped, so a much later render cannot take focus.
  useEffect(() => {
    const id = focusId.current;
    if (!id) return;
    focusId.current = null;
    document.getElementById(id)?.focus();
  });

  const savedPick = pickUsable(saved, (s) => s, picked, chosenId);
  const pastPick = pickUsable(past, (p) => p.rx, picked, chosenId);
  const chosen =
    active === "saved" ? savedPick?.id : active === "past" ? pastPick?.rx.id : undefined;

  function uploaded(item: RxListItem) {
    setPicked(item.id);
    setMode("saved");
    focusId.current = rxOptionId(SAVED_PREFIX, item.id);
    onUploaded(item);
    announce(C.sent(item.patientName));
  }

  function cancelled() {
    if (saved.length > 0) {
      setMode("saved");
      // The chosen saved prescription, or the "Saved" mode itself when none is usable.
      focusId.current = savedPick ? rxOptionId(SAVED_PREFIX, savedPick.id) : `${MODE_NAME}-saved`;
    } else setCancels((n) => n + 1); // nothing to go back to: a fresh, empty form that takes focus
  }

  return (
    <div className="cstep-body enter" data-body>
      <p className="cstep-lede">
        {C.ledeStart}
        <b>{C.count(rxLines.length)}</b>: {rxLines.map((l) => l.name).join(", ")}
        {C.ledeEnd}
      </p>
      {modes.length > 1 ? (
        <Segmented<Mode>
          name={MODE_NAME}
          legend={C.modeLegend}
          options={modes.map((m) => ({
            value: m,
            label: m === "saved" ? C.modeSaved : m === "upload" ? C.modeUpload : C.modePast,
          }))}
          value={active}
          onChange={setMode}
        />
      ) : null}
      {active === "saved" ? (
        <fieldset className="opts">
          <legend className="sr-only">{C.savedLegend}</legend>
          {saved.map((s) => (
            <RxOption
              key={s.id}
              name="rx"
              idPrefix={SAVED_PREFIX}
              rxId={s.id}
              rx={s}
              title={s.patientName}
              text={savedText(s)}
              checked={s.id === savedPick?.id}
              onPick={() => setPicked(s.id)}
            />
          ))}
        </fieldset>
      ) : null}
      {active === "past" ? (
        <fieldset className="opts">
          <legend className="sr-only">{C.pastLegend}</legend>
          {past.map((p) => (
            <RxOption
              key={p.orderNumber}
              name="rxpast"
              idPrefix="rxp"
              rxId={p.rx.id}
              rx={p.rx}
              title={
                <>
                  {C.fromOrder} <span className="mono">{p.orderNumber}</span>
                </>
              }
              text={`${p.rx.patientName} · ${p.itemsLabel} · ${C.ordered(formatIstDay(istDayOf(p.orderedAt)))}`}
              checked={p.rx.id === pastPick?.rx.id}
              onPick={() => setPicked(p.rx.id)}
            />
          ))}
        </fieldset>
      ) : null}
      {active === "upload" ? (
        <UploadPanel
          key={cancels}
          focusOnLoad={cancels > 0}
          smsOffered={smsOffered}
          googleOffered={googleOffered}
          onUploaded={uploaded}
          onCancel={cancelled}
        />
      ) : chosen ? (
        <div className="cstep-actions">
          <Button variant="forest" size="lg" onClick={() => onChosen(chosen)}>
            {C.use}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
