import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const notFound = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
);
vi.mock("next/navigation", async (orig) => ({ ...(await orig<object>()), notFound }));

import AdminCatchAll from "./page";
import AdminNotFound from "../../not-found";

describe("an unknown /admin/<path>", () => {
  it("the catch-all page calls notFound(), so the (admin) not-found renders inside the admin shell", () => {
    expect(() => AdminCatchAll()).toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalledTimes(1);
  });

  it("the admin not-found is admin copy with a link back to the dashboard, not store chrome", () => {
    render(<AdminNotFound />);
    expect(screen.getByRole("heading", { name: "Page not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to the dashboard" })).toHaveAttribute(
      "href",
      "/admin",
    );
  });
});
