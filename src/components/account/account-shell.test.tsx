import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ROUTES } from "@/config/routes";
import { findClaims } from "../../../tests/helpers/claims";
import { ACCOUNT_COPY } from "./account-copy";
import { ACCOUNT_ROUTES, ACCOUNT_SECTIONS, type AccountSection } from "./account-routes";
import { AccountShell } from "./account-shell";
import { SignInPanel } from "./sign-in-panel";

vi.mock("@/components/auth/sign-out-button", () => ({
  SignOutButton: ({ className }: { className?: string }) => (
    <button type="button" className={className}>
      Sign out
    </button>
  ),
}));

const LABELS = ["Profile", "Addresses", "Prescriptions", "Orders", "Privacy"];

describe("account routes", () => {
  it("lists the five sections in rail order and pins two to ROUTES", () => {
    expect(ACCOUNT_SECTIONS).toEqual([
      "profile",
      "addresses",
      "prescriptions",
      "orders",
      "privacy",
    ]);
    expect(ACCOUNT_ROUTES).toEqual({
      profile: "/account",
      addresses: "/account/addresses",
      prescriptions: "/account/prescriptions",
      orders: "/account/orders",
      privacy: "/account/privacy",
    });
    expect(ACCOUNT_ROUTES.prescriptions).toBe(ROUTES.uploadRx);
    expect(ACCOUNT_ROUTES.orders).toBe(ROUTES.orders);
    expect(ACCOUNT_ROUTES.profile).toBe(ROUTES.account);
  });

  it("has a label for every section", () => {
    expect(ACCOUNT_SECTIONS.map((s) => ACCOUNT_COPY[s])).toEqual(LABELS);
  });
});

describe("AccountShell", () => {
  it("renders the five links in order with their hrefs", () => {
    render(
      <AccountShell current="prescriptions">
        <p>body</p>
      </AccountShell>,
    );
    const nav = screen.getByRole("navigation", { name: "Your account" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((a) => a.textContent)).toEqual(LABELS);
    expect(links.map((a) => a.getAttribute("href"))).toEqual(
      ACCOUNT_SECTIONS.map((s) => ACCOUNT_ROUTES[s]),
    );
  });

  it.each(ACCOUNT_SECTIONS)("marks only %s as the current page", (current: AccountSection) => {
    render(
      <AccountShell current={current}>
        <p>body</p>
      </AccountShell>,
    );
    const marked = document.querySelectorAll('[aria-current="page"]');
    expect(marked).toHaveLength(1);
    expect(marked[0]).toHaveAttribute("href", ACCOUNT_ROUTES[current]);
  });

  it("is one main#main with the title, the children and one Sign out under the rail", () => {
    const { container } = render(
      <AccountShell current="orders">
        <p>body text</p>
      </AccountShell>,
    );
    expect(container.querySelectorAll("main#main")).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(ACCOUNT_COPY.title);
    expect(screen.getAllByRole("button", { name: "Sign out" })).toHaveLength(1);
    const side = container.querySelector(".acct-grid > .acct-side")!;
    expect(side.querySelector("nav.tabs")).not.toBeNull();
    expect(side.querySelector(".acct-signout")).not.toBeNull();
    expect(container.querySelector(".acct-grid > .tab-panel")).toHaveTextContent("body text");
  });

  it("says nothing that findClaims flags", () => {
    const { container } = render(
      <AccountShell current="profile">
        <p>x</p>
      </AccountShell>,
    );
    expect(findClaims(container.textContent ?? "")).toEqual([]);
    expect(findClaims(Object.values(ACCOUNT_COPY).join(" "))).toEqual([]);
  });

  it("adds no live region of its own", () => {
    const { container } = render(
      <AccountShell current="profile">
        <p>x</p>
      </AccountShell>,
    );
    expect(container.querySelector("[aria-live]")).toBeNull();
    expect(container.querySelector("[role=status], [role=alert]")).toBeNull();
  });
});

describe("AccountShell signed out (V2 m6)", () => {
  it("leaves Sign out out while the section shows its sign-in panel, and brings it back after", () => {
    const { rerender } = render(
      <AccountShell current="profile">
        <SignInPanel next="/account" />
      </AccountShell>,
    );
    expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
    expect(screen.getByRole("navigation", { name: ACCOUNT_COPY.rail })).toBeInTheDocument();
    rerender(
      <AccountShell current="profile">
        <p>signed in</p>
      </AccountShell>,
    );
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
  });
});

describe("AccountShell on a phone (V2 m9)", () => {
  it("scrolls the row of tabs so the current one is in view, centred", () => {
    const proto = HTMLElement.prototype;
    const spies = [
      vi.spyOn(proto, "scrollWidth", "get").mockReturnValue(600),
      vi.spyOn(proto, "clientWidth", "get").mockReturnValue(390),
      vi.spyOn(proto, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        const current = this.getAttribute("aria-current") === "page";
        return { left: current ? 420 : 0, width: current ? 90 : 390 } as DOMRect;
      }),
    ];
    render(
      <AccountShell current="orders">
        <p>body</p>
      </AccountShell>,
    );
    const row = screen.getByRole("navigation", { name: ACCOUNT_COPY.rail });
    expect(row.scrollLeft).toBe(420 - (390 - 90) / 2);
    spies.forEach((s) => s.mockRestore());
  });
});
