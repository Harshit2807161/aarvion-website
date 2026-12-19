import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchSessionContact } from "./enquiry-api";

const answer = (body: unknown, status = 200) =>
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body), { status }));

afterEach(() => vi.restoreAllMocks());

describe("fetchSessionContact", () => {
  it("gives the signed-in customer's details, the mobile as the form's 10 digits", async () => {
    answer({
      user: { id: "x", name: "Asha", phone: "+919876543210", email: null, role: "customer" },
    });
    expect(await fetchSessionContact()).toEqual({ name: "Asha", phone: "9876543210", email: "" });
  });

  it("is null when signed out or on a failure", async () => {
    answer({ user: null });
    expect(await fetchSessionContact()).toBeNull();
    answer({}, 500);
    expect(await fetchSessionContact()).toBeNull();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("offline"));
    expect(await fetchSessionContact()).toBeNull();
  });
});
