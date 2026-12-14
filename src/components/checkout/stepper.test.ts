import { describe, expect, it } from "vitest";
import {
  checkoutReducer,
  initialCheckout,
  type CheckoutAction,
  type CheckoutState,
} from "./stepper";

const run = (actions: CheckoutAction[], from: CheckoutState = initialCheckout()) =>
  actions.reduce(checkoutReducer, from);
const NEEDS = { rxNeeded: true } as const;
const to4 = () =>
  run([
    { type: "choose_address", id: "a1", ...NEEDS },
    { type: "next", ...NEEDS },
    { type: "choose_rx", id: "r1", ...NEEDS },
    { type: "next", ...NEEDS },
    { type: "choose_method", method: "cod" },
    { type: "next", ...NEEDS },
  ]);

describe("checkoutReducer", () => {
  it("starts on the address step with nothing done or chosen", () => {
    expect(initialCheckout()).toEqual({
      step: 1,
      done: new Set(),
      addressId: null,
      rxId: null,
      method: null,
    });
  });

  it("will not leave a step without its choice", () => {
    expect(run([{ type: "next", ...NEEDS }]).step).toBe(1);
    expect(
      run([
        { type: "choose_address", id: "a1", ...NEEDS },
        { type: "next", ...NEEDS },
      ]).step,
    ).toBe(2);
    expect(
      run([
        { type: "choose_address", id: "a1", ...NEEDS },
        { type: "next", ...NEEDS },
        { type: "next", ...NEEDS },
      ]).step,
    ).toBe(2);
  });

  it("ignores goto to a step that is not done yet, allows the current and done ones", () => {
    const s = run([
      { type: "choose_address", id: "a1", ...NEEDS },
      { type: "next", ...NEEDS },
    ]);
    expect(checkoutReducer(s, { type: "goto", step: 3, ...NEEDS })).toBe(s);
    expect(checkoutReducer(s, { type: "goto", step: 1, ...NEEDS }).step).toBe(1);
    expect(checkoutReducer(s, { type: "goto", step: 2, ...NEEDS }).step).toBe(2);
  });

  it("walks to the review with every choice kept", () => {
    const s = to4();
    expect(s.step).toBe(4);
    expect([...s.done].sort()).toEqual([1, 2, 3]);
    expect(s).toMatchObject({ addressId: "a1", rxId: "r1", method: "cod" });
  });

  it("clears the later choices and returns to step 2 when the address changes at the review", () => {
    const s = checkoutReducer(checkoutReducer(to4(), { type: "goto", step: 1, ...NEEDS }), {
      type: "choose_address",
      id: "a2",
      ...NEEDS,
    });
    expect(s).toMatchObject({ step: 2, addressId: "a2", rxId: null, method: null });
    expect([...s.done]).toEqual([1]);
  });

  it("keeps everything when the same address is chosen again", () => {
    const back = checkoutReducer(to4(), { type: "goto", step: 1, ...NEEDS });
    const s = checkoutReducer(back, { type: "choose_address", id: "a1", ...NEEDS });
    expect(s.rxId).toBe("r1");
    expect(s.method).toBe("cod");
  });

  it("clears the method when the prescription changes", () => {
    const back = checkoutReducer(to4(), { type: "goto", step: 2, ...NEEDS });
    const s = checkoutReducer(back, { type: "choose_rx", id: "r2", ...NEEDS });
    expect(s).toMatchObject({ step: 3, rxId: "r2", method: null, addressId: "a1" });
    expect([...s.done].sort()).toEqual([1, 2]);
  });

  it("reset_after(step) drops the later choices and lands on the next step", () => {
    const s = checkoutReducer(to4(), { type: "reset_after", step: 2, ...NEEDS });
    expect(s).toMatchObject({ step: 3, rxId: "r1", method: null });
    expect([...s.done].sort()).toEqual([1, 2]);
  });

  it("requires rxNeeded on every action that can cross step 2, so a forgotten flag is a compile error", () => {
    const s = initialCheckout();
    // @ts-expect-error rxNeeded is required
    checkoutReducer(s, { type: "next" });
    // @ts-expect-error rxNeeded is required
    checkoutReducer(s, { type: "goto", step: 2 });
    // @ts-expect-error rxNeeded is required
    checkoutReducer(s, { type: "choose_address", id: "a1" });
    // @ts-expect-error rxNeeded is required
    checkoutReducer(s, { type: "choose_rx", id: "r1" });
    // @ts-expect-error rxNeeded is required
    checkoutReducer(s, { type: "reset_after", step: 1 });
  });

  it("a cart with no prescription goes from the address straight to payment", () => {
    const s = run([
      { type: "choose_address", id: "a1", rxNeeded: false },
      { type: "next", rxNeeded: false },
    ]);
    expect(s.step).toBe(3);
  });

  it("skips the prescription step, shown done, when nothing needs one", () => {
    const skip = { rxNeeded: false } as const;
    const s = run([
      { type: "choose_address", id: "a1", ...skip },
      { type: "next", ...skip },
    ]);
    expect(s.step).toBe(3);
    expect(s.rxId).toBeNull();
    expect(s.done.has(2)).toBe(true);
    expect(checkoutReducer(s, { type: "goto", step: 2, ...skip })).toBe(s);
    const changed = checkoutReducer(checkoutReducer(s, { type: "goto", step: 1, ...skip }), {
      type: "choose_address",
      id: "a2",
      ...skip,
    });
    expect(changed.step).toBe(3);
  });
  describe("reconcile (a re-read of the checkout changed what the state refers to)", () => {
    const BOTH = { cod: true, prepaid: true };
    const reconcile = (
      s: CheckoutState,
      addressIds: string[],
      rxNeeded = true,
      rxIds: string[] = ["r1", "r2"],
      methods = BOTH,
    ) => checkoutReducer(s, { type: "reconcile", addressIds, rxNeeded, rxIds, methods });

    it("keeps everything when the chosen address is still there and rx need is unchanged", () => {
      const s = to4();
      expect(reconcile(s, ["a1", "a2"])).toBe(s);
    });

    it("clears a chosen address that no longer exists, and the steps after it, back to step 1", () => {
      const s = reconcile(to4(), ["a2"]);
      expect(s).toEqual({ ...initialCheckout(), step: 1 });
    });

    it("leaves a state with no chosen address alone", () => {
      const s = initialCheckout();
      expect(reconcile(s, [])).toBe(s);
    });

    it("moves off step 2 when the cart stops needing a prescription, and counts step 2 done", () => {
      const at2 = run([
        { type: "choose_address", id: "a1", ...NEEDS },
        { type: "next", ...NEEDS },
      ]);
      const s = reconcile(at2, ["a1"], false);
      expect(s.step).toBe(3);
      expect(s.done).toEqual(new Set([1, 2]));
      expect(s.rxId).toBeNull();
    });

    it("drops the prescription and marks step 2 done when it is no longer needed past step 2", () => {
      const s = reconcile(to4(), ["a1"], false);
      expect(s.step).toBe(4);
      expect(s.rxId).toBeNull();
      expect(s.method).toBe("cod");
      expect(s.done.has(2)).toBe(true);
    });

    it("reopens step 2 when a skipped prescription step is needed after all", () => {
      const skipped = run([
        { type: "choose_address", id: "a1", rxNeeded: false },
        { type: "next", rxNeeded: false },
        { type: "choose_method", method: "cod" },
        { type: "next", rxNeeded: false },
      ]);
      expect(skipped.step).toBe(4);
      const s = reconcile(skipped, ["a1"], true);
      expect(s.step).toBe(2);
      expect(s.done).toEqual(new Set([1]));
      expect(s.method).toBeNull();
      expect(s.addressId).toBe("a1");
    });

    it("drops a chosen prescription the re-read no longer lists, back to step 2, so a stale id is never sent", () => {
      const s = reconcile(to4(), ["a1"], true, ["r2"]);
      expect(s.step).toBe(2);
      expect(s.rxId).toBeNull();
      expect(s.method).toBeNull();
      expect(s.done).toEqual(new Set([1]));
      expect(s.addressId).toBe("a1");
    });

    it("drops a payment method that is no longer offered, back to step 3", () => {
      const s = reconcile(to4(), ["a1"], true, ["r1"], { cod: false, prepaid: true });
      expect(s.step).toBe(3);
      expect(s.method).toBeNull();
      expect(s.rxId).toBe("r1");
      expect(s.done).toEqual(new Set([1, 2]));
    });

    it("drops a method no longer offered even when the same re-read stops needing a prescription", () => {
      const s = reconcile(to4(), ["a1"], false, [], { cod: false, prepaid: true });
      expect(s.step).toBe(3);
      expect(s.method).toBeNull();
      expect(s.rxId).toBeNull();
      expect(s.done).toEqual(new Set([1, 2]));
      expect(s.addressId).toBe("a1");
    });

    it("drops the prescription but keeps a method still offered when it stops being needed", () => {
      const s = reconcile(to4(), ["a1"], false, [], { cod: true, prepaid: false });
      expect(s.step).toBe(4);
      expect(s.method).toBe("cod");
      expect(s.rxId).toBeNull();
    });

    it("keeps a method that is still offered", () => {
      const s = to4();
      expect(reconcile(s, ["a1"], true, ["r1"], { cod: true, prepaid: false })).toBe(s);
    });
  });
});
