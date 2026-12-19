"use client";

/**
 * One prescription as a radio card in the checkout's prescription step (prototype
 * `label.opt.opt-rx`): the Rx mark, the patient (or the past order) as the title, a line of text,
 * the status tag and, when it says something, the reason. A prescription is usable only when the
 * server says so (`usable`: approved and inside its 6 months, or pending and under 180 days old, O1's `rxUsableAt`); an
 * unusable one is a disabled radio whose reason is tied to it with `aria-describedby`. The saved
 * list never shows the file name (the R ruling): the kind and the upload day say which one it is.
 */
import { StatusTag, type StatusTone } from "@/components/base/badge";
import { Icon, type IconName } from "@/components/base/icon";
import type { RxListItem } from "@/components/rx/rx-api";
import { formatIstDay, istDayOf, RX_PAGE_COPY as P } from "@/components/rx/rx-page-copy";
import type { CheckoutRxOption } from "@/server/orders/checkout";
import { CHECKOUT_COPY } from "./checkout-copy";

const C = CHECKOUT_COPY.rx;

const TONE: Record<RxListItem["status"], StatusTone> = {
  approved: "ok",
  under_review: "wait",
  expired: "off",
  rejected: "bad",
};

function tagText(rx: RxListItem): string {
  switch (rx.status) {
    case "approved":
      return rx.validUntilDay ? P.approved(formatIstDay(rx.validUntilDay)) : P.approvedPlain;
    case "expired":
      return rx.expiredOnDay ? P.expiredOn(formatIstDay(rx.expiredOnDay)) : P.expired;
    case "rejected":
      return P.rejected;
    default:
      return P.underReview;
  }
}

/** The prescription's status tag: "Approved · valid until <day>", "Under review", "Expired on <day>", "Rejected". */
export function RxTag({ rx }: { rx: RxListItem }) {
  return <StatusTag tone={TONE[rx.status]}>{tagText(rx)}</StatusTag>;
}

/** Why an option is disabled, or what a usable pending one means; null for a plain usable one. */
function why(rx: CheckoutRxOption): { icon: IconName; text: string } | null {
  if (!rx.usable) {
    if (rx.status === "rejected") return { icon: "alert", text: C.rejectedWhy };
    return { icon: "clock", text: rx.status === "under_review" ? C.staleWhy : C.expiredWhy };
  }
  return rx.status === "under_review" ? { icon: "info", text: C.pendingWhy } : null;
}

/** The usable prescription that was `picked`, else the one already chosen, else the first usable. */
export function pickUsable<T>(
  items: readonly T[],
  rxOf: (t: T) => CheckoutRxOption,
  picked: string | null,
  chosen: string | null,
): T | undefined {
  const usable = items.filter((i) => rxOf(i).usable);
  return (
    usable.find((i) => rxOf(i).id === picked) ??
    usable.find((i) => rxOf(i).id === chosen) ??
    usable[0]
  );
}

/** The radio's id: the step focuses an uploaded prescription's radio by it. */
export const rxOptionId = (idPrefix: string, rxId: string) => `${idPrefix}-opt-${rxId}`;

export function RxOption({
  name,
  idPrefix,
  rxId,
  rx,
  title,
  text,
  checked,
  onPick,
}: {
  name: string;
  idPrefix: string;
  rxId: string;
  rx: CheckoutRxOption;
  title: React.ReactNode;
  text: string;
  checked: boolean;
  onPick(): void;
}) {
  const reason = why(rx);
  const whyId = `${idPrefix}-why-${rxId}`;
  return (
    <label className="opt opt-rx">
      <input
        className="opt-input"
        type="radio"
        name={name}
        id={rxOptionId(idPrefix, rxId)}
        value={rxId}
        checked={checked}
        disabled={!rx.usable}
        aria-describedby={reason ? whyId : undefined}
        onChange={onPick}
      />
      <span className="opt-radio" aria-hidden="true" />
      <span className="rx-doc" aria-hidden="true">
        <span>Rx</span>
      </span>
      <span className="opt-body">
        <span className="opt-title">{title}</span>
        <span className="opt-text">{text}</span>
        <RxTag rx={rx} />
        {reason ? (
          <span className="opt-why" id={whyId}>
            <Icon name={reason.icon} size={18} />
            <span>{reason.text}</span>
          </span>
        ) : null}
      </span>
    </label>
  );
}

export function savedText(rx: RxListItem): string {
  const kind = rx.kind === "pdf" ? `${P.pdf} · ${P.pages(rx.pages)}` : P.photo;
  return `${kind} · ${P.uploaded(formatIstDay(istDayOf(rx.uploadedAt)))}`;
}
