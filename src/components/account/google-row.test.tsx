import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_COPY as C } from "./account-copy";
import { GoogleRow } from "./google-row";

vi.mock("@/components/feedback/toast", () => ({ toast: vi.fn() }));
import { toast } from "@/components/feedback/toast";

let status = 200;
let body: unknown = { google: null };
beforeEach(() => {
  vi.mocked(toast).mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ status, ok: status < 300, json: async () => body })),
  );
});
afterEach(() => vi.unstubAllGlobals());

const flush = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
function row(connected: boolean, email: string | null = "asha@gmail.com") {
  const spies = { onDisconnected: vi.fn(), onSignedOut: vi.fn() };
  render(<GoogleRow connected={connected} email={email} {...spies} />);
  return spies;
}

describe("GoogleRow", () => {
  it("says how to connect, with no button, when not connected", () => {
    row(false);
    expect(screen.getByText(C.googleOff)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each([
    ["asha@gmail.com", C.googleRelinkGmail],
    ["Asha@GoogleMail.com", C.googleRelinkGmail],
    ["asha@clinic.example", C.googleRelinkOther],
    [null, C.googleRelinkOther],
  ])("tells %s before Disconnect how Google could come back", (email, said) => {
    row(true, email);
    expect(screen.getByText(said)).toBeInTheDocument();
  });

  it("disconnects with a DELETE and says so", async () => {
    const spies = row(true);
    expect(screen.getByText(C.googleOn)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: C.googleDisconnect }));
    await flush();
    expect(fetch).toHaveBeenCalledWith(
      "/api/account/google",
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(spies.onDisconnected).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledWith(`${C.googleGone} ${C.googleRelinkGmail}`);
  });

  it("explains a refusal without a verified email, and hands a 401 to the page", async () => {
    status = 409;
    body = { error: "email_required" };
    const spies = row(true);
    fireEvent.click(screen.getByRole("button", { name: C.googleDisconnect }));
    await flush();
    expect(screen.getByText(C.googleNeedsEmail)).toBeInTheDocument();
    expect(spies.onDisconnected).not.toHaveBeenCalled();
    status = 401;
    fireEvent.click(screen.getByRole("button", { name: C.googleDisconnect }));
    await flush();
    expect(spies.onSignedOut).toHaveBeenCalledOnce();
  });
});
