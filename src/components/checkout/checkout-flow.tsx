"use client";

/**
 * The checkout's step state, shared by the rail in the band and the steps in the body. The page
 * (a server component) wraps both in `CheckoutFlow`; `CheckoutPage` reports `rxNeeded` once the
 * checkout has loaded (`null` until then, which keeps every rail button locked). The reducer is
 * `checkoutReducer`; `go` and `dispatch` always carry the current `rxNeeded`, so no caller can
 * forget it.
 */
import {
  createContext,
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
  setRxNeeded: (needed: boolean | null) => void;
  /** Dispatches an action; the flow adds `rxNeeded`. */
  send: Dispatch<DistributiveOmit<CheckoutAction, "rxNeeded">>;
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
  const flow = useMemo<Flow>(
    () => ({
      state,
      rxNeeded,
      setRxNeeded,
      send: (a) => dispatch({ ...a, rxNeeded: rxNeeded ?? true } as CheckoutAction),
    }),
    [state, rxNeeded],
  );
  return <FlowContext.Provider value={flow}>{children}</FlowContext.Provider>;
}

export function useCheckoutFlow(): Flow {
  const flow = useContext(FlowContext);
  if (!flow) throw new Error("useCheckoutFlow needs a CheckoutFlow");
  return flow;
}
