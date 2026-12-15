import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../../../tests/helpers/claims";

const flag = vi.hoisted(() => ({ approved: false }));
vi.mock("@/server/privacy/inventory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/privacy/inventory")>();
  return {
    ...actual,
    get RETENTION_NOTICE_APPROVED() {
      return flag.approved;
    },
  };
});

import PrivacyPage from "./page";
import { PERSONAL_DATA } from "@/server/privacy/inventory";

afterEach(() => {
  cleanup();
  flag.approved = false;
});

const keepSection = (container: HTMLElement) =>
  [...container.querySelectorAll("section")].find(
    (s) => s.querySelector("h2")?.textContent === "Where it is stored and for how long",
  )!;

describe("Privacy policy: how long we keep each kind of data", () => {
  it("renders To be added while the notice is not approved", () => {
    const { container } = render(<PrivacyPage />);
    const p = [...keepSection(container).querySelectorAll("p")].find((x) =>
      x.textContent?.includes("How long we keep each kind of data"),
    )!;
    expect(p.querySelector(".pending")?.textContent).toBe("To be added");
    expect(keepSection(container).querySelector("ul")).toBeNull();
  });

  it("renders one item per personal entry, with its notice, once approved", () => {
    flag.approved = true;
    const { container } = render(<PrivacyPage />);
    const items = [...keepSection(container).querySelectorAll("li")].map((li) => li.textContent);
    const personal = PERSONAL_DATA.filter((e) => e.personal && !e.devOnly);
    expect(personal.length).toBeGreaterThan(5);
    expect(items).toEqual(personal.map((e) => e.notice));
    expect(keepSection(container).textContent).not.toContain(
      "How long we keep each kind of data: To be added",
    );
    expect(findClaims(container.textContent!)).toEqual([]);
  });

  it("still tells people they can download their data or ask us to delete their account", () => {
    render(<PrivacyPage />);
    expect(
      screen.getByText(
        "You can download your data, or ask us to delete your account, from your account page.",
      ),
    ).toBeInTheDocument();
  });
});
