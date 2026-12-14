/**
 * The checkout's step state, pure. A step is open when it is the current one or done; a change to
 * an earlier step clears the later choices (an address change can alter which prescription or
 * payment is usable), so the review can never show a combination the customer did not pick.
 * Step 2 is skipped, and counts as done, when the cart holds nothing that needs a prescription:
 * every action that can move across it carries `rxNeeded` (`rx.needed` of `GET /api/checkout`),
 * required by the type so a forgotten flag cannot strand a cart with no prescription on step 2.
 * `reconcile` runs when a re-read of the checkout arrives: a chosen address that is no longer saved
 * is cleared (the steps fall back to step 1), a changed `rxNeeded` moves step 2 on or reopens it,
 * a chosen prescription the read no longer lists is cleared (back to step 2), and a method the read
 * no longer offers is cleared (back to step 3), so a stale choice is never sent.
 */
export type Step = 1 | 2 | 3 | 4;
export type CheckoutState = {
  step: Step;
  done: ReadonlySet<Step>;
  addressId: string | null;
  rxId: string | null;
  method: "cod" | "prepaid" | null;
};

type Needs = { rxNeeded: boolean };
export type CheckoutAction =
  | ({ type: "choose_address"; id: string } & Needs)
  | ({ type: "choose_rx"; id: string | null } & Needs)
  | { type: "choose_method"; method: "cod" | "prepaid" }
  | ({ type: "next" } & Needs)
  | ({ type: "goto"; step: Step } & Needs)
  | ({ type: "reset_after"; step: Step } & Needs)
  | ({
      type: "reconcile";
      addressIds: readonly string[];
      /** Every prescription id the read offers (saved, and past orders' `rx.id`). */
      rxIds: readonly string[];
      /** Which methods the read allows (COD within its limit, prepaid while online payments are on). */
      methods: { cod: boolean; prepaid: boolean };
    } & Needs);

export const initialCheckout = (): CheckoutState => ({
  step: 1,
  done: new Set(),
  addressId: null,
  rxId: null,
  method: null,
});

const STEPS: readonly Step[] = [1, 2, 3, 4];

/** The first step that is not done, counting a skipped step 2 as done. */
function firstOpen(done: ReadonlySet<Step>, rxNeeded: boolean): Step {
  return STEPS.find((s) => !done.has(s) && !(s === 2 && !rxNeeded)) ?? 4;
}

/** Marks a skipped step 2 done, so the stepper shows it done once it is passed. */
function withSkip(done: ReadonlySet<Step>, rxNeeded: boolean, step: Step): ReadonlySet<Step> {
  return !rxNeeded && step > 2 ? new Set([...done, 2 as Step]) : done;
}

function resetAfter(s: CheckoutState, after: Step | 0, rxNeeded: boolean): CheckoutState {
  const done = new Set([...s.done].filter((d) => d <= after));
  const step = firstOpen(done, rxNeeded);
  return {
    ...s,
    step,
    done: withSkip(done, rxNeeded, step),
    rxId: after < 2 ? null : s.rxId,
    method: after < 3 ? null : s.method,
  };
}

export function checkoutReducer(s: CheckoutState, a: CheckoutAction): CheckoutState {
  const rxNeeded = a.type === "choose_method" || a.rxNeeded;
  switch (a.type) {
    case "choose_address": {
      if (a.id === s.addressId) return s;
      const later = s.done.has(2) || s.done.has(3) || s.rxId !== null || s.method !== null;
      const next = { ...s, addressId: a.id };
      return later
        ? resetAfter({ ...next, done: new Set([...s.done, 1 as Step]) }, 1, rxNeeded)
        : next;
    }
    case "choose_rx": {
      if (a.id === s.rxId) return s;
      const next = { ...s, rxId: a.id };
      return s.done.has(3) || s.method !== null ? resetAfter(next, 2, rxNeeded) : next;
    }
    case "choose_method":
      return a.method === s.method ? s : { ...s, method: a.method };
    case "next": {
      const ready =
        (s.step === 1 && s.addressId !== null) ||
        (s.step === 2 && s.rxId !== null) ||
        (s.step === 3 && s.method !== null);
      if (!ready) return s;
      const done = new Set([...s.done, s.step]);
      const step = firstOpen(done, rxNeeded);
      return { ...s, step, done: withSkip(done, rxNeeded, step) };
    }
    case "goto":
      if (a.step === 2 && !rxNeeded) return s;
      return a.step === s.step || s.done.has(a.step) ? { ...s, step: a.step } : s;
    case "reset_after":
      return resetAfter(s, a.step, rxNeeded);
    case "reconcile": {
      if (s.addressId !== null && !a.addressIds.includes(s.addressId)) {
        return resetAfter({ ...s, addressId: null }, 0, rxNeeded);
      }
      let next = s;
      if (!rxNeeded && (s.step === 2 || s.rxId !== null || (s.step > 2 && !s.done.has(2)))) {
        const done = new Set(s.done);
        const step = s.step === 2 ? firstOpen(done, false) : s.step;
        next = { ...s, rxId: null, step, done: withSkip(done, false, step) };
      }
      if (rxNeeded && s.done.has(2) && s.rxId === null) return resetAfter(s, 1, true);
      if (rxNeeded && s.rxId !== null && !a.rxIds.includes(s.rxId)) {
        return resetAfter({ ...s, rxId: null }, 1, true);
      }
      // Checked on every path, also after the prescription step was just skipped, so a method the
      // read no longer offers is never sent.
      if (next.method !== null && !a.methods[next.method]) {
        return resetAfter({ ...next, method: null }, 2, rxNeeded);
      }
      return next;
    }
  }
}
