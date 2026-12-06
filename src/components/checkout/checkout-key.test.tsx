import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHECKOUT_KEY, checkoutKey, choiceOf, dropKey } from "./checkout-key";

const A = choiceOf("a1", "r1", "cod");

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe("checkoutKey", () => {
  it("names the choices: address, prescription or none, and method", () => {
    expect(A).toBe("a1|r1|cod");
    expect(choiceOf("a1", null, "prepaid")).toBe("a1|none|prepaid");
  });

  it("gives the same key to the same choices on the same cart rev, and stores it", () => {
    const k = checkoutKey(3, A);
    expect(k).toMatch(/^[0-9a-f-]{36}$/);
    expect(checkoutKey(3, A)).toBe(k);
    expect(JSON.parse(sessionStorage.getItem(CHECKOUT_KEY)!)).toEqual({
      cartRev: 3,
      keys: { [A]: k },
    });
  });

  it("gives changed choices their own key and keeps the first one", () => {
    const k = checkoutKey(3, A);
    const other = checkoutKey(3, choiceOf("a2", "r1", "cod"));
    expect(other).not.toBe(k);
    expect(checkoutKey(3, A)).toBe(k);
  });

  it("starts afresh on a new cart rev", () => {
    const k = checkoutKey(3, A);
    expect(checkoutKey(4, A)).not.toBe(k);
    expect(Object.keys(JSON.parse(sessionStorage.getItem(CHECKOUT_KEY)!).keys)).toEqual([A]);
  });

  it("dropKey forgets one key, so the next one is fresh", () => {
    const k = checkoutKey(3, A);
    const b = checkoutKey(3, choiceOf("a2", null, "cod"));
    dropKey(3, A);
    expect(checkoutKey(3, A)).not.toBe(k);
    expect(checkoutKey(3, choiceOf("a2", null, "cod"))).toBe(b);
  });

  it("ignores a corrupt stored value", () => {
    sessionStorage.setItem(CHECKOUT_KEY, "{not json");
    expect(checkoutKey(3, A)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("with storage blocked, keeps the key in memory so a retry still replays", () => {
    const blocked = () => {
      throw new Error("blocked");
    };
    const get = vi.fn(blocked);
    vi.stubGlobal("sessionStorage", { getItem: get, setItem: blocked });
    const k = checkoutKey(7, A);
    expect(checkoutKey(7, A)).toBe(k);
    expect(get).toHaveBeenCalled();
  });
});
