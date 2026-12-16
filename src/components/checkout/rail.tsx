"use client";

import { Icon } from "@/components/base/icon";
import { cn } from "@/lib/cn";
import { CHECKOUT_COPY as C } from "./checkout-copy";
import { useCheckoutFlow } from "./checkout-flow";
import type { Step } from "./stepper";

/**
 * The progress rail in the band (`ol.prog`). Server-rendered it is step 1 current with every
 * button locked, and it stays locked until the checkout has loaded. After that only a done step
 * is a button (a skipped prescription step, shown done, is not); the current step is no stop that
 * does nothing. A press goes back to that step. Every button is locked while an order is being
 * placed or handed off (`placement.locked`).
 */
export function Rail() {
  const { state, rxNeeded, send, placement } = useCheckoutFlow();
  const ready = rxNeeded !== null;
  return (
    <ol className="prog" aria-label={C.railLabel}>
      {C.rail.map((label, i) => {
        const n = (i + 1) as Step;
        const current = n === state.step;
        const done = state.done.has(n) && !current;
        const skipped = n === 2 && rxNeeded === false;
        return (
          <li
            key={label}
            className={cn("prog-item", current && "is-current", done && "is-done")}
            data-prog={n}
          >
            <button
              className="prog-step"
              type="button"
              data-goto={n}
              disabled={!ready || !done || skipped || placement.locked}
              aria-current={current ? "step" : undefined}
              onClick={() => send({ type: "goto", step: n })}
            >
              <span className="prog-dot">
                {done ? (
                  <>
                    <Icon name="check" />
                    <span className="sr-only">done</span>
                  </>
                ) : (
                  n
                )}
              </span>
              <span className="prog-label">{label}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
