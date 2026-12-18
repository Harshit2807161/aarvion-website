import { describe, expect, it } from "vitest";
import { isPersonActivity } from "./activity-event";

/** D24 re-review N1: a held or stuck key, or a script, must not keep an unattended session alive. */
describe("isPersonActivity", () => {
  const ev = (o: { isTrusted: boolean; repeat?: boolean; type?: string }) =>
    ({
      type: o.type ?? "keydown",
      isTrusted: o.isTrusted,
      repeat: o.repeat ?? false,
    }) as unknown as Event;
  it("counts a trusted click, key or wheel", () => {
    for (const type of ["pointerdown", "keydown", "wheel"])
      expect(isPersonActivity(ev({ type, isTrusted: true }))).toBe(true);
  });
  it("ignores an auto-repeated key (OS key repeat of a held or stuck key)", () => {
    expect(isPersonActivity(ev({ isTrusted: true, repeat: true }))).toBe(false);
  });
  it("ignores an event a script dispatched", () => {
    expect(isPersonActivity(ev({ type: "pointerdown", isTrusted: false }))).toBe(false);
  });
});
