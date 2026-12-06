"use client";

/**
 * The checkout's step state, shared by the rail in the band and the steps in the body. The page
 * (a server component) wraps both in `CheckoutFlow`; `CheckoutPage` calls `report` each time a
 * read of the checkout arrives: `rxNeeded` is `null` until then (and after a failed read), which
 * keeps every rail button locked and makes `send` do nothing, so a step can never be crossed on a
 * guess. `report` also reconciles the state with the fresh read (`reconcile` in the reducer: an
 * address, prescription or payment method that is gone is cleared, a changed prescription need
 * moves step 2 on or reopens it).
 * `send` always carries the current `rxNeeded`, so no caller can forget it.
 *
 * The flow also holds the review step's placement lock (`placement`), so it outlives the step: the
 * page renders `ReviewStep` only at step 4, and a lock kept in the step would reset when it
 * unmounts. While a placement is in flight or handed off (the browser is leaving for the payment
 * or the order page), `send` ignores every action (no Change, rail press or Continue can move the
 * steps), the rail is locked, and Place stays busy. A fresh read still reconciles, so a late reply
 * checks `placement.stepNow()` and never opens a payment from another step.
 *
 * A prepaid hand-off leaves with `location.assign`, and `/checkout` can be kept in the
 * back-forward cache: Back from the order page would then show this page with the lock still
 * handed off and everything frozen. On a `pageshow` that restores the page (`persisted`), the lock
 * is released and `restored` goes up; the page re-reads the checkout whenever it changes, since the
 * order placed meanwhile may have changed the cart.
 */
import {
  createContext,
  useCallback,
  type Dispatch,
  useEffect,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  type CheckoutAction,
  type CheckoutState,
  checkoutReducer,
  initialCheckout,
  type Step,
} from "./stepper";

type Flow = {
  state: CheckoutState;
  /** `rx.needed` of the loaded checkout; null while it is not loaded. */
  rxNeeded: boolean | null;
  /** A read of the checkout arrived (what the state refers to), or null when it failed. */
  report: (read: CheckoutRead | null) => void;
  /**
   * Dispatches an action; the flow adds `rxNeeded`. Does nothing until the checkout has loaded, or
   * while `placement.locked`.
   */
  send: Dispatch<DistributiveOmit<CheckoutAction, "rxNeeded">>;
  placement: Placement;
  /** Goes up each time the page is restored from the back-forward cache; re-read the checkout. */
  restored: number;
};
/** The review step's one-placement lock. */
export type Placement = {
  /** A placement is in flight or handed off: steps cannot move and Place stays busy. */
  locked: boolean;
  /** Takes the lock; false when it is already taken (a second press, a remounted step). */
  begin(): boolean;
  /** A refusal: the customer can change things and place again. */
  release(): void;
  /** The order went to the payment or the order page: stays locked until the browser leaves. */
  handOff(): void;
  /** The current step, read when a late reply arrives. */
  stepNow(): Step;
};
export type CheckoutRead = {
  rxNeeded: boolean;
  addressIds: readonly string[];
  rxIds: readonly string[];
  methods: { cod: boolean; prepaid: boolean };
};
type DistributiveOmit<T, K extends string> = T extends unknown ? Omit<T, K> : never;

const FlowContext = createContext<Flow | null>(null);

export function CheckoutFlow({
  children,
  initialState,
}: {
  children: ReactNode;
  /** A restored state (tests; a later task may restore a session). */
  initialState?: CheckoutState;
}) {
  const [state, dispatch] = useReducer(checkoutReducer, initialState ?? initialCheckout());
  const [rxNeeded, setRxNeeded] = useState<boolean | null>(null);
  const lock = useRef<"idle" | "placing" | "handed">("idle");
  const [locked, setLocked] = useState(false);
  const [restored, setRestored] = useState(0);
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      lock.current = "idle";
      setLocked(false);
      setRestored((n) => n + 1);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);
  const stepRef = useRef(state.step);
  useLayoutEffect(() => {
    stepRef.current = state.step;
  }, [state.step]);
  const placement = useMemo<Placement>(
    () => ({
      locked,
      begin: () => {
        if (lock.current !== "idle") return false;
        lock.current = "placing";
        setLocked(true);
        return true;
      },
      release: () => {
        if (lock.current !== "placing") return;
        lock.current = "idle";
        setLocked(false);
      },
      handOff: () => {
        lock.current = "handed";
        setLocked(true);
      },
      stepNow: () => stepRef.current,
    }),
    [locked],
  );
  const report = useCallback((read: CheckoutRead | null) => {
    setRxNeeded(read?.rxNeeded ?? null);
    if (read) dispatch({ type: "reconcile", ...read });
  }, []);
  const flow = useMemo<Flow>(
    () => ({
      state,
      rxNeeded,
      report,
      send: (a) => {
        if (rxNeeded !== null && lock.current === "idle") {
          dispatch({ ...a, rxNeeded } as CheckoutAction);
        }
      },
      placement,
      restored,
    }),
    [state, rxNeeded, report, placement, restored],
  );
  return <FlowContext.Provider value={flow}>{children}</FlowContext.Provider>;
}

export function useCheckoutFlow(): Flow {
  const flow = useContext(FlowContext);
  if (!flow) throw new Error("useCheckoutFlow needs a CheckoutFlow");
  return flow;
}
