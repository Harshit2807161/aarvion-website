import { act, render } from "@testing-library/react";
import { useEffect, useState } from "react";
import { vi } from "vitest";
import { mockSearchParams, routerSpies } from "./navigation-mocks";
import { ProductTable } from "@/components/admin/product-table";
import { ADMIN_LIVE_PAGES, AdminShell, type StaffMe } from "@/components/admin/admin-shell";
import type { StaffProductRow } from "@/server/catalogue/admin";
import type { Category } from "@/server/catalogue/schema";

/** Shared fixtures for the products pages' component tests (Task D20). */
export const ADMIN_STAFF: StaffMe = {
  id: "u1",
  displayName: "Asha Verma",
  role: "admin",
  caps: ["dashboard.read", "rx.read", "orders.read", "products.edit"],
  idleMs: 1_800_000,
};
export const OPERATIONS_STAFF: StaffMe = {
  ...ADMIN_STAFF,
  role: "operations",
  caps: ["orders.read"],
};

export const CATEGORIES: Category[] = [
  { slug: "cardiology", name: "Heart care", status: "live", sortOrder: 1 },
  { slug: "diabetology", name: "Diabetes care", status: "live", sortOrder: 2 },
  { slug: "urology", name: "Urinary care", status: "coming_soon", sortOrder: 7 },
];

export const UPDATED_AT = "2026-11-17T00:00:00.000Z";

export function product(slug: string, over: Partial<StaffProductRow> = {}): StaffProductRow {
  return {
    slug,
    name: `Product ${slug}`,
    packLabel: "Strip of 10 tablets",
    composition: [{ ingredient: "Metformin", strength: "500 mg" }],
    dosageForm: "Film-coated tablet",
    category: "diabetology",
    mrpPaise: 63000,
    mrpSource: "pack-back-panel",
    sellingPaise: 61000,
    imageSource: "aarvion",
    needsPhotoSwap: false,
    active: true,
    thumb: { src: `/products/${slug}/aaaaaaaa.webp`, width: 1, height: 1, alt: "pack" },
    updatedAt: UPDATED_AT,
    ...over,
  };
}

export const ROWS: StaffProductRow[] = [
  product("alpha", { name: "Alpha 500", category: "diabetology" }),
  product("bemptor", {
    name: "Bemptor 180",
    category: "cardiology",
    imageSource: "win2age",
    needsPhotoSwap: true,
    mrpPaise: 41000,
    sellingPaise: 39000,
  }),
  product("caftop", {
    name: "Caftop",
    category: "urology",
    active: false,
    imageSource: "win2age",
    needsPhotoSwap: true,
  }),
];

export function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

export type Call = { method: string; path: string; body: unknown };

/**
 * Stubs `fetch`: the two reads answer from `rows` and `CATEGORIES`; anything else goes to `by`
 * (default 200 `{}`). `calls` records every request, with its JSON body.
 */
export function mockProductsApi(
  opts: {
    rows?: StaffProductRow[];
    by?: (call: Call) => Response | undefined;
  } = {},
) {
  const calls: Call[] = [];
  const fn = vi.fn(async (u: string, init?: RequestInit) => {
    const path = new URL(u, "http://x").pathname + new URL(u, "http://x").search;
    const method = init?.method ?? "GET";
    const raw = init?.body;
    const body = typeof raw === "string" ? JSON.parse(raw) : raw;
    const call = { method, path, body };
    calls.push(call);
    const custom = opts.by?.(call);
    if (custom) return custom;
    if (method === "GET" && path.startsWith("/api/admin/products"))
      return json(200, { products: opts.rows ?? ROWS });
    if (method === "GET" && path === "/api/admin/categories")
      return json(200, { categories: CATEGORIES });
    return json(200, {});
  });
  vi.stubGlobal("fetch", fn);
  return { fn, calls };
}

export async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

/** `router.replace` writes the address and renders again, as the real router does. */
function Harness() {
  const [, bump] = useState(0);
  useEffect(() => {
    routerSpies.replace.mockImplementation((url: string) => {
      mockSearchParams.value = new URLSearchParams(url.split("?")[1] ?? "");
      bump((n) => n + 1);
    });
    return () => {
      routerSpies.replace.mockReset();
    };
  }, []);
  return <ProductTable />;
}

export async function mountProducts(me: StaffMe = ADMIN_STAFF) {
  render(
    <AdminShell
      me={me}
      warning={null}
      onSignOut={() => {}}
      onStay={() => {}}
      livePages={ADMIN_LIVE_PAGES}
    >
      <Harness />
    </AdminShell>,
  );
  await flush();
}
