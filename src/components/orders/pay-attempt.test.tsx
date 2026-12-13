import { beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIRMING_TTL_MS, clearConfirming, isConfirming, markConfirming } from "./pay-attempt";

const A = "AAR-2612-00042";
beforeEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("pay-attempt", () => {
  it("remembers an unconfirmed payment for its own order only", () => {
    expect(isConfirming(A)).toBe(false);
    markConfirming(A);
    expect(isConfirming(A)).toBe(true);
    expect(isConfirming("AAR-2612-00043")).toBe(false);
  });

  it("forgets it after the order's 60 minutes, and on clear", () => {
    markConfirming(A, 1_000);
    expect(isConfirming(A, 1_000 + CONFIRMING_TTL_MS - 1)).toBe(true);
    expect(isConfirming(A, 1_000 + CONFIRMING_TTL_MS)).toBe(false);
    markConfirming(A);
    clearConfirming("AAR-2612-00043");
    expect(isConfirming(A)).toBe(true);
    clearConfirming(A);
    expect(isConfirming(A)).toBe(false);
  });

  it("reads corrupt or blocked storage as no attempt, and never throws", () => {
    sessionStorage.setItem("aarv-pay-confirming-v1", "{not json");
    expect(isConfirming(A)).toBe(false);
    sessionStorage.setItem("aarv-pay-confirming-v1", JSON.stringify({ number: 1, at: "x" }));
    expect(isConfirming(A)).toBe(false);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(isConfirming(A)).toBe(false);
    expect(() => markConfirming(A)).not.toThrow();
    expect(() => clearConfirming(A)).not.toThrow();
  });
});
