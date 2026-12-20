import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetEnvForTests } from "@/server/env";
import { findClaims } from "../../../../../tests/helpers/claims";

import PrivacyPage from "./page";
import { PERSONAL_DATA } from "@/server/privacy/inventory";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  resetEnvForTests();
});

const keepSection = (container: HTMLElement) =>
  [...container.querySelectorAll("section")].find(
    (s) => s.querySelector("h2")?.textContent === "Where it is stored and for how long",
  )!;

describe("Privacy policy: how long we keep each kind of data", () => {
  it("lists every kind of personal data with its own notice", () => {
    const { container } = render(<PrivacyPage />);
    const section = keepSection(container);
    const items = [...section.querySelectorAll("li")].map((li) => li.textContent);
    const personal = PERSONAL_DATA.filter((e) => e.personal && !e.devOnly && !e.googleOnly);
    expect(personal.length).toBeGreaterThan(5);
    for (const e of personal) expect(items).toContain(e.notice);
    expect(section.textContent).toContain("within 6 months (180 days)");
    expect(section.textContent).toContain(
      "Encrypted backup copies of the database are kept for 7 days",
    );
    expect(container.querySelector(".pending")).toBeNull();
    expect(findClaims(container.textContent!)).toEqual([]);
  });

  it("names Google, what it gives us and how long we keep it only while Google sign-in is offered", () => {
    const google = PERSONAL_DATA.filter((e) => e.googleOnly || e.withGoogle);
    expect(google.map((e) => e.collection).sort()).toEqual(["google_signins", "users"]);
    const off = render(<PrivacyPage />).container.textContent!;
    expect(off).not.toContain("Google account id");
    expect(off).not.toContain("sign in with Google");
    cleanup();
    vi.stubEnv("GOOGLE_SIGN_IN_FAKE", "1");
    vi.stubEnv("APP_URL", "http://localhost:3000");
    resetEnvForTests();
    const { container } = render(<PrivacyPage />);
    const items = [...keepSection(container).querySelectorAll("li")].map((li) => li.textContent);
    for (const e of google) expect(items.join("\n")).toContain(e.withGoogle ?? e.notice);
    expect(container.textContent).toContain("we keep no Google photo or token");
    expect(container.textContent).toContain("Google, if you sign in with Google");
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
