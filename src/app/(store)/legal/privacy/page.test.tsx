import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { findClaims } from "../../../../../tests/helpers/claims";

import PrivacyPage from "./page";
import { PERSONAL_DATA } from "@/server/privacy/inventory";

afterEach(cleanup);

const keepSection = (container: HTMLElement) =>
  [...container.querySelectorAll("section")].find(
    (s) => s.querySelector("h2")?.textContent === "Where it is stored and for how long",
  )!;

describe("Privacy policy: how long we keep each kind of data", () => {
  it("lists every kind of personal data with its own notice", () => {
    const { container } = render(<PrivacyPage />);
    const section = keepSection(container);
    const items = [...section.querySelectorAll("li")].map((li) => li.textContent);
    const personal = PERSONAL_DATA.filter((e) => e.personal && !e.devOnly);
    expect(personal.length).toBeGreaterThan(5);
    for (const e of personal) expect(items).toContain(e.notice);
    expect(section.textContent).toContain("within 6 months (180 days)");
    expect(section.textContent).toContain(
      "Encrypted backup copies of the database are kept for 7 days",
    );
    expect(container.querySelector(".pending")).toBeNull();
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
