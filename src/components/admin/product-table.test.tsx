import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { findClaims } from "../../../tests/helpers/claims";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_STAFF,
  OPERATIONS_STAFF,
  ROWS,
  UPDATED_AT,
  flush,
  json,
  mockProductsApi,
  mountProducts,
  product,
  type Call,
} from "../../../tests/helpers/admin-products";
import {
  mockPathname,
  mockSearchParams,
  routerSpies,
} from "../../../tests/helpers/navigation-mocks";
import { ADMIN_COPY } from "./admin-copy";
import { ADMIN_LIVE_PAGES } from "./admin-shell";

// `findClaims` minus the staff-only label "Therapy area" (the owner's ruling is about the store).
const claimsIn = (text: string) => findClaims(text.replace(/therapy areas?/gi, ""));
const bodyRows = () => screen.getAllByRole("row").slice(1);
const names = () => bodyRows().map((r) => within(r).getAllByRole("cell")[1]!.textContent);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-16T09:00:00Z") });
  mockPathname.value = "/admin/products";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the table", () => {
  it("is a live admin page, and loads the products and the therapy areas", async () => {
    expect(ADMIN_LIVE_PAGES).toContain("/admin/products");
    const { calls } = mockProductsApi();
    await mountProducts();
    expect(calls.map((c) => c.path).toSorted()).toEqual([
      "/api/admin/categories",
      "/api/admin/products",
    ]);
    expect(screen.getByRole("heading", { level: 1, name: "Products" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "The MRP is for one strip or bottle. The selling price is for one pack as sold, at 30% off its MRP, and is never stored. MRP edits are written to the audit trail.",
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Photo",
      "Product",
      "Composition",
      "Pack",
      "MRP (one strip or bottle)",
      "Selling price (one pack)",
      "Therapy area",
      "Photo",
      "Active",
    ]);
  });

  it("shows each row's price from the server's figures, area name and photo state", async () => {
    mockProductsApi();
    await mountProducts();
    const first = within(bodyRows()[0]!);
    expect(first.getByText("Alpha 500")).toBeInTheDocument();
    expect(first.getByText("Film-coated tablet")).toBeInTheDocument();
    expect(first.getByText("Metformin 500 mg")).toBeInTheDocument();
    expect(first.getByText("Strip of 10 tablets")).toBeInTheDocument();
    expect(first.getByText("₹630")).toBeInTheDocument();
    expect(first.getByText("₹1,323")).toBeInTheDocument();
    expect(first.getByText("Diabetes care")).toBeInTheDocument();
    expect(first.getByText("Aarvion pack")).toBeInTheDocument();
    const swap = within(bodyRows()[1]!);
    expect(swap.getByText("Needs swap")).toBeInTheDocument();
    expect(swap.getByText("Win2Age pack")).toBeInTheDocument();
    expect(swap.getByText("Heart care")).toBeInTheDocument();
  });

  it("'Needs photo swap' lists the Win2Age rows and counts them", async () => {
    mockProductsApi();
    await mountProducts();
    const btn = screen.getByRole("button", { name: /Needs photo swap/ });
    expect(btn).toHaveTextContent("2");
    expect(btn).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(btn);
    expect(btn).toHaveAttribute("aria-pressed", "true");
    expect(names()).toEqual(["Bemptor 180Film-coated tablet", "CaftopFilm-coated tablet"]);
    expect(screen.getByText("2 of 3 products")).toBeInTheDocument();
    fireEvent.click(btn);
    expect(bodyRows()).toHaveLength(3);
  });

  it("filters by therapy area and by status, together", async () => {
    mockProductsApi();
    await mountProducts();
    fireEvent.change(screen.getByLabelText("Therapy area"), { target: { value: "cardiology" } });
    expect(bodyRows()).toHaveLength(1);
    expect(within(bodyRows()[0]!).getByText("Bemptor 180")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Therapy area"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "off" } });
    expect(bodyRows()).toHaveLength(1);
    expect(within(bodyRows()[0]!).getByText("Caftop")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "on" } });
    expect(bodyRows()).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: /Needs photo swap/ }));
    expect(bodyRows()).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Therapy area"), { target: { value: "diabetology" } });
    expect(screen.getByText("No products match.")).toBeInTheDocument();
    expect(screen.getByText("Clear a filter to see all 3.")).toBeInTheDocument();
  });

  it("searches the loaded products by name or slug, together with the filters (V3 m10)", async () => {
    const { calls } = mockProductsApi();
    await mountProducts();
    const before = calls.length;
    const box = screen.getByLabelText("Search");
    fireEvent.change(box, { target: { value: "  bempt " } });
    expect(bodyRows()).toHaveLength(1);
    expect(within(bodyRows()[0]!).getByText("Bemptor 180")).toBeInTheDocument();
    fireEvent.change(box, { target: { value: "CAFTOP" } }); // the slug or the name, any case
    expect(names()).toEqual(["CaftopFilm-coated tablet"]);
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "on" } });
    expect(screen.getByText("No products match.")).toBeInTheDocument();
    expect(screen.getByText("Clear the search or a filter to see all 3.")).toBeInTheDocument();
    fireEvent.change(box, { target: { value: "" } });
    expect(bodyRows()).toHaveLength(2);
    expect(calls.length).toBe(before); // a filter here, not another request
  });

  it("moves between rows with the arrow keys (one row in the tab order)", async () => {
    mockProductsApi();
    await mountProducts();
    const rows = bodyRows();
    expect(rows.map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    rows[0]!.focus();
    fireEvent.keyDown(rows[0]!, { key: "ArrowDown" });
    expect(rows[1]).toHaveFocus();
    expect(rows.map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
    fireEvent.keyDown(rows[1]!, { key: "End" });
    expect(rows[2]).toHaveFocus();
    fireEvent.keyDown(rows[2]!, { key: "Home" });
    expect(rows[0]).toHaveFocus();
  });

  it("a failed load shows an error and Try again, not an empty table", async () => {
    const { fn } = mockProductsApi({
      by: (c) =>
        c.path.startsWith("/api/admin/products") ? json(500, { error: "server" }) : undefined,
    });
    await mountProducts();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The products could not be loaded: something went wrong on our side. Try again in a moment.",
    );
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    fn.mockImplementation(async (u: string) =>
      u.includes("categories") ? json(200, { categories: [] }) : json(200, { products: ROWS }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush();
    expect(bodyRows()).toHaveLength(3);
  });
});

const patches = (calls: Call[]) => calls.filter((c) => c.method === "PATCH");

describe("hiding a product", () => {
  it("asks 'Hide <name> from the store?' and sends active false only after Hide product", async () => {
    const { calls } = mockProductsApi({
      by: (c) =>
        c.method === "PATCH"
          ? json(200, { product: product("alpha", { name: "Alpha 500", active: false }) })
          : undefined,
    });
    await mountProducts();
    const sw = within(bodyRows()[0]!).getByRole("switch", { name: "Alpha 500 active" });
    expect(sw).toHaveAttribute("aria-checked", "true");
    fireEvent.click(sw);
    const ask = screen.getByRole("dialog", { name: "Hide Alpha 500 from the store?" });
    fireEvent.click(within(ask).getByRole("button", { name: "Go back" }));
    expect(patches(calls)).toEqual([]);
    fireEvent.click(sw);
    fireEvent.click(
      within(screen.getByRole("dialog", { name: /Hide Alpha/ })).getByRole("button", {
        name: "Hide product",
      }),
    );
    await flush();
    expect(patches(calls).map((c) => c.body)).toEqual([
      { expectedUpdatedAt: UPDATED_AT, active: false },
    ]);
    expect(
      within(bodyRows()[0]!).getByRole("switch", { name: "Alpha 500 active" }),
    ).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("status")).toHaveTextContent("Alpha 500 is now hidden from the store.");
  });

  it("switching a hidden product on needs no confirm", async () => {
    const { calls } = mockProductsApi({
      by: (c) =>
        c.method === "PATCH" ? json(200, { product: { ...ROWS[2]!, active: true } }) : undefined,
    });
    await mountProducts();
    const region = screen.getByRole("status"); // mounted, empty, before any text is set
    expect(region).toHaveTextContent("");
    fireEvent.click(within(bodyRows()[2]!).getByRole("switch", { name: "Caftop active" }));
    await flush();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(patches(calls)[0]!.body).toEqual({ expectedUpdatedAt: UPDATED_AT, active: true });
    expect(screen.getByRole("status")).toBe(region);
    expect(region).toHaveTextContent("Caftop is now active in the store.");
  });
});

describe("the therapy-area panel", () => {
  it("renames an area and changes its status, sending only what changed", async () => {
    const { calls } = mockProductsApi({
      by: (c) =>
        c.method === "PATCH"
          ? json(200, {
              category: {
                slug: "urology",
                name: "Kidney care",
                status: "coming_soon",
                sortOrder: 7,
              },
            })
          : undefined,
    });
    await mountProducts();
    fireEvent.click(screen.getByRole("button", { name: "Therapy areas" }));
    await flush();
    const dlg = screen.getByRole("dialog", { name: "Therapy areas" });
    const form = within(dlg).getByRole("form", { name: "Edit Urinary care" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Kidney care" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await flush();
    expect(calls.filter((c) => c.method === "PATCH")).toEqual([
      { method: "PATCH", path: "/api/admin/categories/urology", body: { name: "Kidney care" } },
    ]);
    expect(within(dlg).getByRole("status")).toHaveTextContent("Kidney care saved.");
    expect(within(dlg).getByRole("form", { name: "Edit Kidney care" })).toBeInTheDocument();
    fireEvent.click(within(dlg).getByRole("button", { name: "Close panel (Esc)" }));
    // The table's filter and column use the new name.
    expect(
      within(screen.getByLabelText("Therapy area")).getByText("Kidney care"),
    ).toBeInTheDocument();
  });

  it("asks before a live area is hidden or set to coming soon, and sends nothing on Go back (D24 Minor 4)", async () => {
    const { calls } = mockProductsApi({
      by: (c) =>
        c.method === "PATCH"
          ? json(200, {
              category: { slug: "cardiology", name: "Heart care", status: "hidden", sortOrder: 1 },
            })
          : undefined,
    });
    await mountProducts();
    fireEvent.click(screen.getByRole("button", { name: "Therapy areas" }));
    await flush();
    const dlg = screen.getByRole("dialog", { name: "Therapy areas" });
    const form = within(dlg).getByRole("form", { name: "Edit Heart care" });
    fireEvent.change(within(form).getByLabelText("Shown to shoppers"), {
      target: { value: "hidden" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await flush();
    const ask = within(form).getByRole("group", { name: "Take Heart care off the store?" });
    expect(ask).toHaveTextContent(
      "Shoppers will no longer see or buy this area's products until it is live again.",
    );
    expect(calls.filter((c) => c.method === "PATCH")).toEqual([]);
    fireEvent.click(within(ask).getByRole("button", { name: "Go back" }));
    expect(within(form).queryByRole("group", { name: /off the store/ })).toBeNull();
    expect(within(form).getByLabelText("Shown to shoppers")).toHaveValue("hidden");
    expect(calls.filter((c) => c.method === "PATCH")).toEqual([]);
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await flush();
    fireEvent.click(within(form).getByRole("button", { name: "Take it off the store" }));
    await flush();
    expect(calls.filter((c) => c.method === "PATCH")).toEqual([
      { method: "PATCH", path: "/api/admin/categories/cardiology", body: { status: "hidden" } },
    ]);
  });

  it("returns focus to the Therapy areas button when the panel closes", async () => {
    mockProductsApi();
    await mountProducts();
    const btn = screen.getByRole("button", { name: "Therapy areas" });
    btn.focus();
    fireEvent.click(btn);
    await flush();
    document.body.focus();
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Therapy areas" })).getByRole("button", {
        name: "Close panel (Esc)",
      }),
    );
    expect(btn).toHaveFocus();
  });

  it.each([
    [429, "rate_limited", /Too many changes/],
    [403, "forbidden", /role cannot edit/],
    [400, "constructor", /could not be saved/],
  ])("words a %s %s on an area save", async (status, error, words) => {
    mockProductsApi({
      by: (c) => (c.method === "PATCH" ? json(status, { error }) : undefined),
    });
    await mountProducts();
    fireEvent.click(screen.getByRole("button", { name: "Therapy areas" }));
    await flush();
    const form = within(screen.getByRole("dialog", { name: "Therapy areas" })).getByRole("form", {
      name: "Edit Urinary care",
    });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Kidney care" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await flush();
    expect(within(form).getByRole("alert")).toHaveTextContent(words);
  });

  it.each([
    [400, "no_active_products", /cannot go live with no active product/],
    [400, "claims_not_allowed", /makes a claim the store cannot make/],
    [400, "invalid_request", /2 to 40 characters/],
  ])("says why a %s %s is refused", async (status, error, words) => {
    mockProductsApi({
      by: (c) => (c.method === "PATCH" ? json(status, { error }) : undefined),
    });
    await mountProducts();
    fireEvent.click(screen.getByRole("button", { name: "Therapy areas" }));
    await flush();
    const form = within(screen.getByRole("dialog", { name: "Therapy areas" })).getByRole("form", {
      name: "Edit Urinary care",
    });
    fireEvent.change(within(form).getByLabelText("Shown to shoppers"), {
      target: { value: "live" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await flush();
    expect(within(form).getByRole("alert")).toHaveTextContent(words);
  });
});

describe("filters in the address", () => {
  it("writes each filter to the address and reads them back", async () => {
    mockProductsApi();
    await mountProducts();
    fireEvent.change(screen.getByLabelText("Therapy area"), { target: { value: "cardiology" } });
    expect(routerSpies.replace).toHaveBeenLastCalledWith("/admin/products?area=cardiology", {
      scroll: false,
    });
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "on" } });
    expect(routerSpies.replace).toHaveBeenLastCalledWith(
      "/admin/products?area=cardiology&status=on",
      { scroll: false },
    );
    fireEvent.click(screen.getByRole("button", { name: /Needs photo swap/ }));
    expect(routerSpies.replace).toHaveBeenLastCalledWith(
      "/admin/products?area=cardiology&status=on&swap=1",
      { scroll: false },
    );
    expect(bodyRows()).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Therapy area"), { target: { value: "" } });
    expect(routerSpies.replace).toHaveBeenLastCalledWith("/admin/products?status=on&swap=1", {
      scroll: false,
    });
  });

  it("opens on the filters in the address, and ignores values it does not know", async () => {
    mockSearchParams.value = new URLSearchParams("area=urology&status=off&swap=1");
    mockProductsApi();
    await mountProducts();
    expect(screen.getByLabelText("Therapy area")).toHaveValue("urology");
    expect(screen.getByLabelText("Status")).toHaveValue("off");
    expect(screen.getByRole("button", { name: /Needs photo swap/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(bodyRows()).toHaveLength(1);
    cleanup();
    mockSearchParams.value = new URLSearchParams("area=nope&status=maybe&swap=yes");
    await mountProducts();
    expect(screen.getByLabelText("Therapy area")).toHaveValue("");
    expect(bodyRows()).toHaveLength(3);
  });
});

describe("a default MRP", () => {
  it("is marked '(default)' in the table, and only then", async () => {
    mockProductsApi({
      rows: [
        ROWS[0]!,
        { ...ROWS[1]!, mrpPaise: 40400, sellingPaise: 38400, mrpSource: "default" },
        ROWS[2]!,
      ],
    });
    await mountProducts();
    expect(within(bodyRows()[1]!).getByText("₹404 (default)")).toBeInTheDocument();
    expect(within(bodyRows()[0]!).queryByText(/default/)).not.toBeInTheDocument();
  });
});

describe("a switch in flight", () => {
  it("is locked until the answer comes, so a second click sends nothing", async () => {
    let release!: (r: Response) => void;
    const { calls } = mockProductsApi({
      by: (c) =>
        c.method === "PATCH"
          ? (new Promise<Response>((r) => (release = r)) as unknown as Response)
          : undefined,
    });
    await mountProducts();
    const sw = within(bodyRows()[2]!).getByRole("switch", { name: "Caftop active" });
    fireEvent.click(sw);
    await flush();
    expect(sw).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(sw);
    fireEvent.click(sw);
    await flush();
    expect(patches(calls)).toHaveLength(1);
    await act(async () => release(json(200, { product: { ...ROWS[2]!, active: true } })));
    expect(sw).not.toHaveAttribute("aria-disabled", "true");
    expect(sw).toHaveAttribute("aria-checked", "true");
  });
});

describe("focus around the hide question", () => {
  const sw = () => within(bodyRows()[0]!).getByRole("switch", { name: "Alpha 500 active" });
  const ask = () => screen.getByRole("dialog", { name: "Hide Alpha 500 from the store?" });

  it("returns to the switch after Go back, Escape and Hide product", async () => {
    mockProductsApi({
      by: (c) =>
        c.method === "PATCH"
          ? json(200, { product: product("alpha", { name: "Alpha 500", active: false }) })
          : undefined,
    });
    await mountProducts();
    sw().focus();
    fireEvent.click(sw());
    document.body.focus();
    fireEvent.click(within(ask()).getByRole("button", { name: "Go back" }));
    expect(sw()).toHaveFocus();

    sw().focus();
    fireEvent.click(sw());
    document.body.focus();
    fireEvent(ask(), new Event("cancel", { cancelable: true }));
    expect(sw()).toHaveFocus();

    sw().focus();
    fireEvent.click(sw());
    document.body.focus();
    fireEvent.click(within(ask()).getByRole("button", { name: "Hide product" }));
    await flush();
    expect(sw()).toHaveFocus();
  });
});

describe("opening a row", () => {
  it("a click or Enter opens the edit panel, and focus returns to the row after Close", async () => {
    mockProductsApi();
    await mountProducts();
    const row = bodyRows()[0]!;
    row.focus();
    fireEvent.keyDown(row, { key: "Enter" });
    expect(screen.getByRole("dialog", { name: "Alpha 500" })).toBeInTheDocument();
    document.body.focus();
    fireEvent.click(screen.getByRole("button", { name: "Close panel (Esc)" }));
    expect(row).toHaveFocus();
    fireEvent.click(within(bodyRows()[1]!).getByText("Bemptor 180"));
    expect(screen.getByRole("dialog", { name: "Bemptor 180" })).toBeInTheDocument();
  });

  it("Enter on the switch inside a row does not open the panel", async () => {
    mockProductsApi();
    await mountProducts();
    const sw = within(bodyRows()[0]!).getByRole("switch", { name: "Alpha 500 active" });
    fireEvent.keyDown(sw, { key: "Enter" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("a hide that drops the row", () => {
  it("moves focus to the row now under the cursor", async () => {
    mockProductsApi({
      by: (c) =>
        c.method === "PATCH"
          ? json(200, { product: product("alpha", { name: "Alpha 500", active: false }) })
          : undefined,
    });
    await mountProducts();
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "on" } });
    const sw = within(bodyRows()[0]!).getByRole("switch", { name: "Alpha 500 active" });
    fireEvent.click(sw);
    fireEvent.click(
      within(screen.getByRole("dialog", { name: /Hide Alpha/ })).getByRole("button", {
        name: "Hide product",
      }),
    );
    await flush();
    expect(bodyRows()).toHaveLength(1);
    expect(bodyRows()[0]).toHaveFocus();
  });
});

describe("rows that drop out of the list", () => {
  it("keeps one row in the tab order when the cursor row is filtered away", async () => {
    mockProductsApi();
    await mountProducts();
    bodyRows()[2]!.focus();
    fireEvent.keyDown(bodyRows()[1]!, { key: "End" });
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "on" } });
    expect(bodyRows()).toHaveLength(2);
    expect(bodyRows().filter((r) => r.tabIndex === 0)).toHaveLength(1);
  });
});

describe("a stale switch", () => {
  it("offers Reload, which fetches the list again and shows the newer row", async () => {
    let list = ROWS;
    const { calls } = mockProductsApi({
      by: (c) => {
        if (c.method === "PATCH") return json(409, { error: "stale" });
        if (c.method === "GET" && c.path.startsWith("/api/admin/products"))
          return json(200, { products: list });
        return undefined;
      },
    });
    await mountProducts();
    fireEvent.click(within(bodyRows()[2]!).getByRole("switch", { name: "Caftop active" }));
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("changed since you opened it");
    list = [...ROWS.slice(0, 2), product("caftop", { name: "Caftop 2", active: false })];
    const before = calls.filter((c) => c.method === "GET").length;
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await flush();
    expect(calls.filter((c) => c.method === "GET").length).toBeGreaterThan(before);
    expect(within(bodyRows()[2]!).getByText("Caftop 2")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("a refused switch", () => {
  const refuse = (status: number, error: string) =>
    mockProductsApi({ by: (c) => (c.method === "PATCH" ? json(status, { error }) : undefined) });

  it("a refused switch in the table is reported above the table", async () => {
    refuse(409, "last_active_product");
    await mountProducts();
    fireEvent.click(within(bodyRows()[0]!).getByRole("switch", { name: "Alpha 500 active" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: /Hide Alpha/ })).getByRole("button", {
        name: "Hide product",
      }),
    );
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent(/last active product/);
    expect(
      within(bodyRows()[0]!).getByRole("switch", { name: "Alpha 500 active" }),
    ).toHaveAttribute("aria-checked", "true");
  });
});

describe("access and words", () => {
  it("a role without the products capability sees no list and asks for none", async () => {
    const { fn } = mockProductsApi();
    await mountProducts(OPERATIONS_STAFF);
    expect(fn).not.toHaveBeenCalled();
    expect(screen.getByText("Your role cannot edit products.")).toBeInTheDocument();
  });

  it("uses no claim in its words, open or closed", async () => {
    mockProductsApi();
    await mountProducts(ADMIN_STAFF);
    expect(claimsIn(document.body.textContent ?? "")).toEqual([]);
    const strings: string[] = [];
    const walk = (v: unknown) => {
      if (typeof v === "string") strings.push(v);
      else if (typeof v === "function") strings.push(String((v as (a: string) => unknown)("Name")));
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(ADMIN_COPY.products);
    expect(strings.flatMap(claimsIn)).toEqual([]);
  });
});
