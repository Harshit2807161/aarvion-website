"use client";

/**
 * The /checkout body: the steps column and the order summary. It loads `GET /api/checkout` after
 * hydration (the page shell is static), so a signed-out visitor sees a sign-in link, an empty
 * cart the empty state, and a failed load a retry. The step state is the page's `CheckoutFlow`
 * (shared with the rail); the sections are headings only for now: the address, prescription and
 * payment steps (O15 to O17) fill them.
 *
 * Sign in is a real link to `/login?next=/checkout`: this layout mounts no account pill, so the
 * header dialog's `openLogin` event would have no listener. The login page returns here on its own.
 */
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { buttonClass } from "@/components/base/button-class";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import { EmptyState } from "@/components/shell/empty-state";
import { ROUTES } from "@/config/routes";
import { cn } from "@/lib/cn";
import type { CheckoutView } from "@/server/orders/checkout";
import { getCheckout } from "./checkout-api";
import { CHECKOUT_COPY as C } from "./checkout-copy";
import { useCheckoutFlow } from "./checkout-flow";
import { OrderSummary } from "./order-summary";
import type { CheckoutState } from "./stepper";

type Load =
  | { kind: "loading" }
  | { kind: "out" }
  | { kind: "failed" }
  | { kind: "ready"; view: CheckoutView };

const STEPS = [1, 2, 3, 4] as const;
const LOGIN_HREF = `${ROUTES.login}?next=${encodeURIComponent(ROUTES.checkout)}`;

function Steps({ state, rxNeeded }: { state: CheckoutState; rxNeeded: boolean | null }) {
  return (
    <div className="co-steps">
      {STEPS.map((n) => {
        const done = state.done.has(n) && n !== state.step;
        return (
          <section
            key={n}
            className={cn("cstep", n === state.step ? "is-current" : done ? "is-done" : "is-todo")}
            data-cstep={n}
          >
            <div className="cstep-head">
              <span className="cstep-num" aria-hidden="true">
                {n}
              </span>
              <h2 id={`s${n}-h`} tabIndex={-1}>
                {C.headings[n - 1]}
              </h2>
            </div>
            {n === 2 && rxNeeded === false && done && <p className="cstep-summary">{C.noRx}</p>}
          </section>
        );
      })}
    </div>
  );
}

export function CheckoutPage() {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const reading = useRef<AbortController | null>(null);
  const { state, rxNeeded, report } = useCheckoutFlow();
  const shownStep = useRef(state.step);

  const read = useCallback(() => {
    reading.current?.abort();
    const ctrl = new AbortController();
    reading.current = ctrl;
    void getCheckout().then((r) => {
      if (ctrl.signal.aborted) return;
      report(r.ok ? { rxNeeded: r.view.rx.needed, addressIds: r.view.addresses.map((a) => a.id) } : null);
      if (r.ok) setLoad({ kind: "ready", view: r.view });
      else setLoad({ kind: r.error === "unauthenticated" ? "out" : "failed" });
    });
  }, [report]);

  useEffect(() => {
    read();
    return () => reading.current?.abort();
  }, [read]);

  // Moving to a step focuses its heading, which is what a screen reader speaks; the first render
  // does not move focus. (Nothing is announced as well: that would say the step twice.)
  useEffect(() => {
    if (shownStep.current === state.step) return;
    shownStep.current = state.step;
    document.getElementById(`s${state.step}-h`)?.focus();
  }, [state.step]);

  if (load.kind === "loading") {
    return (
      <div className="co-loading" aria-busy="true">
        <p>{C.loading}</p>
      </div>
    );
  }

  if (load.kind === "out") {
    return (
      <EmptyState
        count="In"
        title={C.signInTitle}
        actions={
          <Link className={buttonClass()} href={LOGIN_HREF}>
            {C.signIn}
          </Link>
        }
      >
        {C.signInBody}
      </EmptyState>
    );
  }

  if (load.kind === "failed") {
    return (
      <div className="co-loading">
        <p className="note note--bad">
          <Icon name="alert" size={22} />
          <span>{C.loadFailed}</span>
        </p>
        <Button
          variant="quiet"
          onClick={() => {
            setLoad({ kind: "loading" });
            read();
          }}
        >
          {C.retry}
        </Button>
      </div>
    );
  }

  const { view } = load;
  if (view.cart.lines.length === 0) {
    return (
      <EmptyState
        count="0"
        title={C.emptyTitle}
        actions={
          <Link className={buttonClass({ variant: "forest", size: "lg" })} href={ROUTES.cart}>
            {C.toCart}
          </Link>
        }
      >
        {C.emptyBody}
      </EmptyState>
    );
  }

  return (
    <div className="co-grid">
      <Steps state={state} rxNeeded={rxNeeded} />
      <OrderSummary view={view} />
    </div>
  );
}
