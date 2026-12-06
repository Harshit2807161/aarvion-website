"use client";

/**
 * The /checkout body: the steps column and the order summary. It loads `GET /api/checkout` after
 * hydration (the page shell is static), so a signed-out visitor sees a sign-in link, an empty
 * cart the empty state, and a failed load a retry. The step state is the page's `CheckoutFlow`
 * (shared with the rail). The address step (O15) fills section 1 and the prescription step (O16)
 * section 2: each shows its body while it is the current step, and a summary with "Change" once it
 * is done (a cart with no prescription medicine skips step 2: "No prescription needed"); the
 * payment step (O17) fills the others. A step's body is not rendered while its step is not current, so nothing
 * hidden can be tabbed to.
 *
 * Sign in is a real link to `/login?next=/checkout`: this layout mounts no account pill, so the
 * header dialog's `openLogin` event would have no listener. The login page returns here on its own.
 */
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { buttonClass } from "@/components/base/button-class";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import type { RxListItem } from "@/components/rx/rx-api";
import { EmptyState } from "@/components/shell/empty-state";
import { ROUTES } from "@/config/routes";
import { cn } from "@/lib/cn";
import type { AddressView } from "@/server/account/addresses";
import type { CheckoutRxOption, CheckoutView } from "@/server/orders/checkout";
import { AddressStep, addressSummary } from "./address-step";
import type { Added } from "./address-form";
import { getCheckout } from "./checkout-api";
import { CHECKOUT_COPY as C } from "./checkout-copy";
import { type CheckoutRead, useCheckoutFlow } from "./checkout-flow";
import { LOGIN_HREF } from "./login-href";
import { OrderSummary } from "./order-summary";
import { RxTag } from "./rx-option";
import { RxStep } from "./rx-step";
import type { CheckoutState } from "./stepper";

type Load =
  | { kind: "loading" }
  | { kind: "out" }
  | { kind: "failed" }
  | { kind: "ready"; view: CheckoutView };

const STEPS = [1, 2, 3, 4] as const;

/** What a read of the checkout offers, for the flow to drop any choice that is gone. */
const readOf = (view: CheckoutView): CheckoutRead => ({
  rxNeeded: view.rx.needed,
  addressIds: view.addresses.map((a) => a.id),
  // Only usable ones: a prescription that expired or was rejected since cannot be sent either.
  rxIds: [...view.rx.saved, ...view.rx.past.map((p) => p.rx)]
    .filter((r) => r.usable)
    .map((r) => r.id),
  methods: { cod: view.payment.cod.allowed, prepaid: view.payment.onlineEnabled },
});

/** What a done step 2 says: the patient's name and the prescription's status tag. */
function RxSummary({ rx }: { rx: CheckoutRxOption }) {
  return (
    <p className="cstep-summary">
      <b>{rx.patientName}</b>
      <br />
      <RxTag rx={rx} />
    </p>
  );
}

function Steps({
  state,
  rxNeeded,
  addresses,
  rx,
  rxLines,
  onAdded,
  onLimit,
  onUploaded,
}: {
  state: CheckoutState;
  rxNeeded: boolean | null;
  addresses: AddressView[];
  rx: CheckoutView["rx"];
  rxLines: readonly { name: string }[];
  onAdded(added: Added): void;
  onLimit(): void;
  onUploaded(item: RxListItem): void;
}) {
  const { send } = useCheckoutFlow();
  const chosen = addresses.find((a) => a.id === state.addressId);
  const chosenRx =
    rx.saved.find((r) => r.id === state.rxId) ?? rx.past.find((p) => p.rx.id === state.rxId)?.rx;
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
              {(n === 1 || (n === 2 && rxNeeded)) && done && (
                <button
                  className="link"
                  type="button"
                  onClick={() => send({ type: "goto", step: n })}
                >
                  {C.address.change}
                  <span className="sr-only"> {n === 1 ? C.address.changeFor : C.rx.changeFor}</span>
                </button>
              )}
            </div>
            {n === 1 && done && chosen && <p className="cstep-summary">{addressSummary(chosen)}</p>}
            {n === 1 && n === state.step && (
              <AddressStep
                addresses={addresses}
                chosenId={state.addressId}
                onChosen={(id) => {
                  send({ type: "choose_address", id });
                  send({ type: "next" });
                }}
                onAdded={onAdded}
                onLimit={onLimit}
              />
            )}
            {n === 2 && rxNeeded && done && chosenRx && <RxSummary rx={chosenRx} />}
            {n === 2 && n === state.step && rxNeeded && (
              <RxStep
                rx={rx}
                rxLines={rxLines}
                chosenId={state.rxId}
                onChosen={(id) => {
                  send({ type: "choose_rx", id });
                  send({ type: "next" });
                }}
                onUploaded={onUploaded}
              />
            )}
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

  /**
   * Reads the checkout. `silent` is a re-read behind a form the customer is filling in: it never
   * shows the loading or failed panels (they would unmount the form and lose what was typed), and
   * a failed one changes nothing.
   */
  const read = useCallback(
    (silent = false) => {
      reading.current?.abort();
      const ctrl = new AbortController();
      reading.current = ctrl;
      void getCheckout().then((r) => {
        if (ctrl.signal.aborted) return;
        if (silent && !r.ok) return;
        report(r.ok ? readOf(r.view) : null);
        if (r.ok) setLoad({ kind: "ready", view: r.view });
        else setLoad({ kind: r.error === "unauthenticated" ? "out" : "failed" });
      });
    },
    [report],
  );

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
      <Steps
        state={state}
        rxNeeded={rxNeeded}
        addresses={view.addresses}
        rx={view.rx}
        rxLines={view.cart.lines.filter((l) => l.rxRequired)}
        onUploaded={(item) =>
          setLoad((l) =>
            l.kind === "ready"
              ? {
                  kind: "ready",
                  view: {
                    ...l.view,
                    // A new upload is under review, which a prescription can be used in.
                    rx: {
                      ...l.view.rx,
                      saved: [
                        { ...item, usable: true },
                        ...l.view.rx.saved.filter((r) => r.id !== item.id),
                      ],
                    },
                  },
                }
              : l,
          )
        }
        onLimit={() => read(true)}
        onAdded={({ addresses }) =>
          setLoad((l) =>
            l.kind === "ready" ? { kind: "ready", view: { ...l.view, addresses } } : l,
          )
        }
      />
      <OrderSummary view={view} />
    </div>
  );
}
