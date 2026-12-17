"use client";

import { type ReactNode, type RefObject, useRef } from "react";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Icon } from "@/components/base/icon";
import { cx } from "@/lib/cx";
import { useDragDismiss } from "./use-drag-dismiss";

export type OverlayProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** `dialog` is centred; `side` is the right-hand drawer. Both are bottom sheets below 640px. */
  variant: "dialog" | "side";
  /** The accessible name of the overlay. */
  title: ReactNode;
  /** Optional mark at the start of the head, before the title (the login dialog's swoosh). */
  mark?: ReactNode;
  /** Optional count shown after the title (cart items, search results). */
  count?: ReactNode;
  /** Accessible name of the Close button (callers pass translated, context-aware text). */
  closeLabel: string;
  /**
   * Element to focus on open; defaults to the first focusable element (Close). A function is
   * called at open, for an element the overlay's children own (the login dialog's first field).
   */
  initialFocus?: RefObject<HTMLElement | null> | (() => HTMLElement | null);
  /**
   * Element to focus when the overlay closes. By default focus returns to whatever had focus when
   * it opened, but Safari and Firefox on macOS do not focus a button on mouse click, so for a
   * click-opened overlay that is `document.body` and focus would be lost. Pass the opener's ref
   * (or another stable control) where the overlay is opened by mouse.
   */
  returnFocusTo?: RefObject<HTMLElement | null>;
  /** Id of an element inside the body that describes the overlay (read after its title). */
  describedBy?: string;
  /** Sticky foot under the scrolling body (totals, primary actions). */
  footer?: ReactNode;
  children: ReactNode;
};

/**
 * The storefront's dialog and side sheet (login, search, mobile menu, cart). Radix supplies the
 * focus trap, Escape, scroll lock, aria-hidden siblings and ARIA wiring; this component supplies
 * the look (src/styles/overlay.css), the phone bottom sheet and its drag-to-dismiss, and focus
 * return to whatever opened it (or `returnFocusTo`), which Radix only does for its own Trigger.
 * The opener is read from `document.activeElement` on open, which is `body` for a mouse click
 * on Safari and Firefox/macOS; see `returnFocusTo`.
 */
export function Overlay({
  open,
  onOpenChange,
  variant,
  title,
  mark,
  count,
  closeLabel,
  initialFocus,
  returnFocusTo,
  describedBy,
  footer,
  children,
}: OverlayProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const grab = useDragDismiss({ panelRef, onDismiss: () => onOpenChange(false) });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        overlayClassName="sheet-scrim"
        ref={panelRef}
        className={cx("sheet-panel", `sheet--${variant}`)}
        aria-describedby={describedBy}
        // Radix hides the rest of the page but does not set aria-modal itself.
        aria-modal="true"
        onOpenAutoFocus={(e) => {
          // Focus has not moved yet, so this is the control that opened the overlay.
          opener.current = document.activeElement as HTMLElement | null;
          const target =
            typeof initialFocus === "function" ? initialFocus() : initialFocus?.current;
          if (target) {
            e.preventDefault();
            target.focus();
          }
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          (returnFocusTo?.current ?? opener.current)?.focus();
          opener.current = null;
        }}
      >
        <div className="sheet-head" {...grab}>
          <span className="sheet-grip" aria-hidden="true" />
          {mark}
          <DialogTitle className="sheet-title">
            {title}
            {count != null ? (
              <>
                {" "}
                <span className="num">{count}</span>
              </>
            ) : null}
          </DialogTitle>
          <DialogClose className="sheet-close" aria-label={closeLabel}>
            <Icon name="close" />
          </DialogClose>
        </div>
        <div className="sheet-body">{children}</div>
        {footer ? <div className="sheet-foot">{footer}</div> : null}
      </DialogContent>
    </Dialog>
  );
}
