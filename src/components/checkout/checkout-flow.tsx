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
 */
import {
  createContext,
  useCallback,
  type Dispatch,
  type ReactNode,
  useContext,
  useMemo,
  useReducer,
  useState,
} from "react";
import {
  type CheckoutAction,
  type CheckoutState,
  checkoutReducer,
  initialCheckout,
} from "./stepper";

type Flow = {
  state: CheckoutState;
  /** `rx.needed` of the loaded checkout; null while it is not loaded. */
  rxNeeded: boolean | null;
  /** A read of the checkout arrived (what the state refers to), or null when it failed. */
  report: (read: CheckoutRead | null) => void;
  /** Dispatches an action; the flow adds `rxNeeded`. Does nothing until the checkout has loaded. */
  send: Dispatch<DistributiveOmit<CheckoutAction, "rxNeeded">>;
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
        if (rxNeeded !== null) dispatch({ ...a, rxNeeded } as CheckoutAction);
      },
    }),
    [state, rxNeeded, report],
  );
  return <FlowContext.Provider value={flow}>{children}</FlowContext.Provider>;
}

export function useCheckoutFlow(): Flow {
  const flow = useContext(FlowContext);
  if (!flow) throw new Error("useCheckoutFlow needs a CheckoutFlow");
  return flow;
}
