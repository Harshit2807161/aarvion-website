import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { announce, clearAnnouncement, LIVE_ID, LiveRegion } from "./live-region";

afterEach(() => vi.useRealTimers());

describe("clearAnnouncement", () => {
  it("empties the region at once and cancels a message still waiting", () => {
    vi.useFakeTimers();
    render(<LiveRegion />);
    const el = document.getElementById(LIVE_ID)!;
    announce("Prescription for Asha Rao sent for review.");
    vi.advanceTimersByTime(60);
    expect(el.textContent).toContain("Asha Rao");
    clearAnnouncement();
    expect(el.textContent).toBe("");
    announce("later");
    clearAnnouncement();
    vi.advanceTimersByTime(100);
    expect(el.textContent).toBe("");
  });

  it("does nothing without a region", () => {
    expect(() => clearAnnouncement()).not.toThrow();
  });
});
