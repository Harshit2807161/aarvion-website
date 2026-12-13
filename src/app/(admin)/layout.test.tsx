import { render } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/fonts", () => ({ fontVariables: "" }));
vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));
vi.mock("@/components/admin/admin-gate", () => ({
  AdminGate: ({ children }: { children: ReactNode }) => <div data-gate>{children}</div>,
}));

import { connection } from "next/server";
import RootLayout from "../layout";
import AdminLayout, { instant, metadata } from "./layout";

async function renderAdminPage() {
  const page = await AdminLayout({ children: <p data-page>page</p> });
  const html = RootLayout({ children: page }) as ReactElement<{ children: ReactElement }>;
  const body = html.props.children as ReactElement<{ children: ReactNode }>;
  return render(<>{body.props.children}</>);
}

beforeEach(() => vi.mocked(connection).mockClear());

describe("admin layout", () => {
  it("is never indexed and titles its pages '<page> · Aarvion admin'", () => {
    expect(metadata).toEqual({
      title: { template: "%s · Aarvion admin", default: "Aarvion admin" },
      robots: { index: false, follow: false },
    });
  });

  it("renders per request (a nonce exists only on a request-time render)", async () => {
    expect(instant).toBe(false);
    await renderAdminPage();
    expect(connection).toHaveBeenCalledTimes(1);
  });

  it("puts the page behind the gate, inside .admin-root, with no store chrome", async () => {
    const { container } = await renderAdminPage();
    expect(container.querySelector(".admin-root [data-gate] [data-page]")).not.toBeNull();
    for (const sel of ["footer", "header[data-store-head]", "[data-announce]"])
      expect(container.querySelector(sel)).toBeNull();
  });

  it("keeps exactly one live region, the root layout's", async () => {
    const { container } = await renderAdminPage();
    expect(container.querySelectorAll("#live")).toHaveLength(1);
  });
});
