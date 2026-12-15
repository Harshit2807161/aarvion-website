import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_COPY } from "./account-copy";
import { SignInPanel } from "./sign-in-panel";

const openLogin = vi.hoisted(() => vi.fn());
vi.mock("@/components/auth/account-pill", () => ({ openLogin }));

beforeEach(() => vi.resetAllMocks());

function panel(extra: { returnFocusId?: string } = {}) {
  render(
    <SignInPanel next="/account/orders" count="0" title="Sign in to see your orders" {...extra}>
      Private to you.
    </SignInPanel>,
  );
  return screen.getByRole("link", { name: ACCOUNT_COPY.signIn });
}

describe("SignInPanel", () => {
  it("is a real link to /login with the encoded next, under the title and body", () => {
    const link = panel();
    expect(link).toHaveAttribute("href", "/login?next=%2Faccount%2Forders");
    expect(screen.getByRole("heading", { name: "Sign in to see your orders" })).toBeInTheDocument();
    expect(screen.getByText("Private to you.")).toBeInTheDocument();
  });

  it("a plain click opens the sign-in dialog instead", async () => {
    await userEvent.click(panel({ returnFocusId: "list" }));
    expect(openLogin).toHaveBeenCalledWith("/account/orders", { returnFocusId: "list" });
  });

  it("a modified click keeps the link", async () => {
    const link = panel();
    const user = userEvent.setup();
    await user.keyboard("{Control>}");
    await user.click(link);
    expect(openLogin).not.toHaveBeenCalled();
  });
});
