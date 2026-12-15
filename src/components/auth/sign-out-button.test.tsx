import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "@/components/feedback/toast";
import { signOut } from "./api";
import { LOGIN_COPY } from "./login-copy";
import { SignOutButton } from "./sign-out-button";

vi.mock("./api", () => ({ signOut: vi.fn() }));
vi.mock("@/components/feedback/toast", () => ({ toast: vi.fn() }));
const out = vi.mocked(signOut);
const assign = vi.fn();
const realLocation = window.location;

beforeEach(() => {
  vi.resetAllMocks();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...realLocation, assign },
  });
});
afterEach(() => {
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
});

describe("SignOutButton", () => {
  it("is a quiet button named Sign out, with the caller's class", () => {
    render(<SignOutButton className="acct-signout" />);
    const b = screen.getByRole("button", { name: "Sign out" });
    expect(b).toHaveClass("btn", "btn-quiet", "acct-signout");
    expect(b.querySelector("svg")).not.toBeNull();
  });

  it("disables itself on click and goes home once signed out", async () => {
    let settle!: (v: "ok") => void;
    out.mockReturnValue(new Promise((r) => (settle = r)));
    render(<SignOutButton />);
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.getByRole("button", { name: "Sign out" })).toBeDisabled();
    expect(assign).not.toHaveBeenCalled();
    settle("ok");
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/"));
    expect(out).toHaveBeenCalledTimes(1);
  });

  it("on failure says so, stays on the page and can be tried again", async () => {
    out.mockResolvedValue("failed");
    render(<SignOutButton />);
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(LOGIN_COPY.signOutFailed, { icon: "alert" }),
    );
    expect(LOGIN_COPY.signOutFailed).toBe("We could not sign you out. Please try again.");
    expect(assign).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Sign out" })).toHaveFocus();
  });
});
