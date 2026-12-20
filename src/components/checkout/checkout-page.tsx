"use client";

/**
 * The /checkout body: the steps column and the order summary. It loads `GET /api/checkout` after
 * hydration (the page shell is static), so a signed-out visitor sees a sign-in link, an empty
 * cart the empty state, and a failed load a retry. The step state is the page's `CheckoutFlow`
 * (shared with the rail). The address step (O15) fills section 1 and the prescription step (O16)
 * section 2: each shows its body while it is the current step, and a summary with "Change" once it
 * is done (a cart with no prescription medicine skips step 2: "No prescription needed"). The
 * payment step (O17) fills section 3 and the review section 4; at the review the earlier sections
 * are not shown (prototype `at-review`), and its "Change" buttons go back to them. A step's body is
 * not rendered while its step is not current, so nothing hidden can be tabbed to.
 *
 * Placing: the review step owns `payOnline` (this page never calls it). `onPlaced` refreshes the
 * cart store (the server emptied the cart for cash on delivery) and opens the order page. A
 * refusal from the review re-reads the checkout silently, whose reconcile returns to the first step
 * whose choice is gone; a refused prescription returns to step 2 with the reason, focused. Lines the server dropped from the cart
 * (`cart.removed`) are said above the steps.
 *
 * Sign in is a real link to `/login?next=/checkout`: this layout mounts no account pill, so the
 * header dialog's `openLogin` event would have no listener. The login page returns here on its own.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchSessionState } from "@/components/auth/session-state";
import { buttonClass } from "@/components/base/button-class";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import type { RxListItem } from "@/components/rx/rx-api";
import { EmptyState } from "@/components/shell/empty-state";
import { ROUTES } from "@/config/routes";
import { cartStore } from "@/lib/cart/store";
import { cx } from "@/lib/cx";
import type { CheckoutRxOption, CheckoutView } from "@/server/orders/checkout";
import { AddressStep, addressSummary } from "./address-step";
import type { Added } from "./address-form";
import { getCheckout } from "./checkout-api";
import { CHECKOUT_COPY as C } from "./checkout-copy";
import { type CheckoutRead, useCheckoutFlow } from "./checkout-flow";
import { LOGIN_HREF } from "./login-href";
import { OrderSummary } from "./order-summary";
import { MethodSummary, PaymentStep, type Method } from "./payment-step";
import { type Placed, type Refused, ReviewStep } from "./review-step";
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

/** The id of the note a refused prescription leaves on step 2 (focused instead of the heading). */
const RX_PROBLEM_ID = "rx-problem";

function Steps({
  state,
  rxNeeded,
  view,
  rxProblem,
  onAdded,
  onLimit,
  onUploaded,
  onPlaced,
  onRefused,
  onRxChosen,
  onPicked,
  smsOffered,
  googleOffered,
}: {
  state: CheckoutState;
  rxNeeded: boolean | null;
  view: CheckoutView;
  rxProblem: boolean;
  onAdded(added: Added): void;
  onLimit(): void;
  onUploaded(item: RxListItem): void;
  onPlaced(placed: Placed): void;
  onRefused(refused: Refused): void;
  /** A prescription was chosen, or an address change cleared it (clears a refused one's reason). */
  onRxChosen(): void;
  /** The payment option selected on step 3, before Continue. */
  onPicked(method: Method | null): void;
  smsOffered?: boolean;
  googleOffered?: boolean;
}) {
  const { send, placement } = useCheckoutFlow();
  const { addresses, rx } = view;
  const rxLines = view.cart.lines.filter((l) => l.rxRequired);
  const chosen = addresses.find((a) => a.id === state.addressId);
  const chosenRx =
    rx.saved.find((r) => r.id === state.rxId) ?? rx.past.find((p) => p.rx.id === state.rxId)?.rx;
  const atReview = state.step === 4;
  return (
    <div className={cx("co-steps", atReview && "at-review")}>
      {view.cart.removed.length > 0 ? (
        <p className="note">
          <Icon name="info" size={22} />
          <span>{C.review.removed}</span>
        </p>
      ) : null}
      {STEPS.filter((n) => !atReview || n === 4).map((n) => {
        const done = state.done.has(n) && n !== state.step;
        return (
          <section
            key={n}
            className={cx("cstep", n === state.step ? "is-current" : done ? "is-done" : "is-todo")}
            data-cstep={n}
          >
            <div className="cstep-head">
              <span className="cstep-num" aria-hidden="true">
                {done ? <Icon name="check" /> : n}
              </span>
              <h2 id={`s${n}-h`} tabIndex={-1}>
                {C.headings[n - 1]}
              </h2>
              {(n === 1 || (n === 2 && rxNeeded) || n === 3) && done && (
                <button
                  className="link"
                  type="button"
                  disabled={placement.locked}
                  onClick={() => send({ type: "goto", step: n })}
                >
                  {C.address.change}
                  <span className="sr-only">
                    {" "}
                    {n === 1 ? C.address.changeFor : n === 2 ? C.rx.changeFor : C.pay.changeFor}
                  </span>
                </button>
              )}
            </div>
            {n === 1 && done && chosen && <p className="cstep-summary">{addressSummary(chosen)}</p>}
            {n === 1 && n === state.step && (
              <AddressStep
                addresses={addresses}
                chosenId={state.addressId}
                onChosen={(id) => {
                  // Choosing another address clears the prescription, and with it a refusal's reason.
                  if (id !== state.addressId) onRxChosen();
                  send({ type: "choose_address", id });
                  send({ type: "next" });
                }}
                onAdded={onAdded}
                onLimit={onLimit}
              />
            )}
            {n === 2 && rxNeeded && done && chosenRx && <RxSummary rx={chosenRx} />}
            {n === 2 && n === state.step && rxNeeded && rxProblem && (
              <p className="note note--bad" id={RX_PROBLEM_ID} tabIndex={-1}>
                <Icon name="alert" size={22} />
                <span>{C.review.rxProblem}</span>
              </p>
            )}
            {n === 2 && n === state.step && rxNeeded && (
              <RxStep
                rx={rx}
                rxLines={rxLines}
                chosenId={state.rxId}
                onChosen={(id) => {
                  onRxChosen();
                  send({ type: "choose_rx", id });
                  send({ type: "next" });
                }}
                onUploaded={onUploaded}
                smsOffered={smsOffered}
                googleOffered={googleOffered}
              />
            )}
            {n === 2 && rxNeeded === false && done && <p className="cstep-summary">{C.noRx}</p>}
            {n === 3 && done && state.method && (
              <p className="cstep-summary">
                <MethodSummary method={state.method} />
              </p>
            )}
            {n === 3 && n === state.step && (
              <PaymentStep
                payment={view.payment}
                payablePaise={view.cart.totals.payablePaise}
                chosen={state.method}
                onPicked={onPicked}
                onChosen={(method) => {
                  send({ type: "choose_method", method });
                  send({ type: "next" });
                }}
              />
            )}
            {n === 4 && n === state.step && rxNeeded !== null && (
              <ReviewStep
                view={view}
                state={state}
                rxNeeded={rxNeeded}
                onPlaced={onPlaced}
                onRefused={onRefused}
                onChange={(step) => send({ type: "goto", step })}
              />
            )}
          </section>
        );
      })}
    </div>
  );
}

export function CheckoutPage({
  smsOffered,
  googleOffered,
}: {
  smsOffered?: boolean;
  googleOffered?: boolean;
}) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const reading = useRef<AbortController | null>(null);
  const { state, rxNeeded, report, send } = useCheckoutFlow();
  const shownStep = useRef(state.step);
  const router = useRouter();
  const [rxProblem, setRxProblem] = useState(false);
  const [picked, setPicked] = useState<Method | null>(null);

  /**
   * Reads the checkout. `silent` is a re-read behind a form the customer is filling in: it never
   * shows the loading or failed panels (they would unmount the form and lose what was typed), and
   * a failed one changes nothing. The first read asks for the session first, so a guest gets
   * the sign-in panel without a 401 from the checkout API in the console (V1 6); "could not find
   * out" still tries the checkout.
   */
  const read = useCallback(
    (silent = false) => {
      reading.current?.abort();
      const ctrl = new AbortController();
      reading.current = ctrl;
      const session = silent ? Promise.resolve(null) : fetchSessionState();
      void session.then(async (s) => {
        if (ctrl.signal.aborted) return;
        if (s?.state === "out") {
          report(null);
          return setLoad({ kind: "out" });
        }
        const r = await getCheckout();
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
  // does not move focus. (Nothing is announced as well: that would say the step twice.) Back on
  // step 2 after a refused prescription, the reason takes focus instead.
  useEffect(() => {
    if (shownStep.current === state.step) return;
    shownStep.current = state.step;
    const problem = state.step === 2 ? document.getElementById(RX_PROBLEM_ID) : null;
    (problem ?? document.getElementById(`s${state.step}-h`))?.focus();
  }, [state.step]);

  const placed = useCallback(
    ({ order }: Placed) => {
      // The review step opens Razorpay itself (and `payOnline` lands on the order page); this is
      // the other way out: a COD order, or a prepaid one that is not being paid now. The server
      // emptied the cart for COD (a kept prepaid cart is just re-read): the store re-reads it.
      void cartStore.signIn();
      router.push(ROUTES.order(order.number));
    },
    [router],
  );

  const refused = useCallback(
    (r: Refused) => {
      if (r.kind === "price_changed") {
        setLoad((l) =>
          l.kind === "ready"
            ? {
                kind: "ready",
                view: {
                  ...l.view,
                  cart: r.cart,
                  cartRev: r.cartRev,
                  payment: { ...l.view.payment, prepaidTotals: r.prepaidTotals },
                },
              }
            : l,
        );
      } else if (r.kind === "rx") {
        setRxProblem(true);
        send({ type: "reset_after", step: 1 });
      }
      // The re-read reconciles the steps with what the server now says (address, prescriptions,
      // the COD limit for the new total, the online switch).
      read(true);
    },
    [read, send],
  );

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
        icon="user"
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
        smsOffered={smsOffered}
        googleOffered={googleOffered}
        state={state}
        rxNeeded={rxNeeded}
        view={view}
        rxProblem={rxProblem}
        onPlaced={placed}
        onRefused={refused}
        onRxChosen={() => setRxProblem(false)}
        onPicked={setPicked}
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
      <OrderSummary view={view} method={state.step === 3 ? picked : state.method} />
    </div>
  );
}
