import { describe, expect, it } from "vitest";
import { readFailureText } from "./read-failure";

/** D24 Minor 1: a failed list read is worded by what answered (the D18 D and D21 B rulings). */
describe("readFailureText", () => {
  const W = "The prescriptions";
  it("blames the connection only when nothing answered", () => {
    expect(readFailureText(W, { status: 0, error: "network" })).toBe(
      "The prescriptions could not be loaded. Check your connection and try again.",
    );
  });
  it("says to wait on a 429, and points at the server on a 5xx", () => {
    expect(readFailureText(W, { status: 429, error: "rate_limited" })).toBe(
      "The prescriptions could not be loaded: too many requests in a short time. Wait a minute and try again.",
    );
    expect(readFailureText(W, { status: 503, error: "network" })).toBe(
      "The prescriptions could not be loaded: something went wrong on our side. Try again in a moment.",
    );
  });
  it("says a 403 is a matter of access", () => {
    expect(readFailureText(W, { status: 403, error: "forbidden" })).toBe(
      "The prescriptions could not be loaded: your account does not have access.",
    );
  });
  it("names the code of any other refusal, or its status when the code is not one", () => {
    expect(readFailureText(W, { status: 400, error: "invalid_cursor" })).toBe(
      "The prescriptions could not be loaded (invalid_cursor).",
    );
    expect(readFailureText(W, { status: 404, error: "network" })).toBe(
      "The prescriptions could not be loaded (404).",
    );
    expect(readFailureText(W, { status: 400, error: "<b>x</b>" })).toBe(
      "The prescriptions could not be loaded (400).",
    );
  });
});
