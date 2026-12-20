import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ROWS,
  UPDATED_AT,
  flush,
  json,
  mockProductsApi,
  mountProducts,
  product,
  type Call,
} from "../../../tests/helpers/admin-products";
import { mockPathname } from "../../../tests/helpers/navigation-mocks";

/** The edit panel and the server's refusals (Task D20). */
const patches = (calls: Call[]) => calls.filter((c) => c.method === "PATCH");
const bodyRows = () => screen.getAllByRole("row").slice(1);

async function openAlpha() {
  fireEvent.click(within(bodyRows()[0]!).getByText("Alpha 500"));
  await flush();
  return screen.getByRole("dialog", { name: "Alpha 500" });
}
const mrpInput = (dlg: HTMLElement) => within(dlg).getByLabelText("MRP (₹ per strip or bottle)");
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
async function save(dlg: HTMLElement) {
  fireEvent.click(within(dlg).getByRole("button", { name: "Save changes" }));
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-16T09:00:00Z") });
  mockPathname.value = "/admin/products";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the MRP field", () => {
  it("prices the whole pack while typing, from the MRP of one strip", async () => {
    mockProductsApi();
    await mountProducts();
    const dlg = await openAlpha();
    expect(within(dlg).getByText("₹1,323")).toBeInTheDocument();
    type(mrpInput(dlg), "650");
    expect(within(dlg).getByText("₹1,365")).toBeInTheDocument();
    expect(within(dlg).getByText("Pack of 3 strips (30 tablets)")).toBeInTheDocument();
    expect(within(dlg).getByText("(30% off MRP)")).toBeInTheDocument();
    type(mrpInput(dlg), "404.50");
    expect(within(dlg).getByText("₹849")).toBeInTheDocument();
    // The label sets the strips, so editing it reprices the pack at once.
    type(within(dlg).getByLabelText("Pack"), "Strip of 15 tablets");
    expect(within(dlg).getByText("₹566")).toBeInTheDocument();
  });

  it("asks for a strip label it can count, and shows no price until it has one", async () => {
    const { calls } = mockProductsApi();
    await mountProducts();
    const dlg = await openAlpha();
    const pack = within(dlg).getByLabelText("Pack");
    type(pack, "Strip of ten tablets");
    expect(within(dlg).getByText("Cannot compute yet")).toBeInTheDocument();
    await save(dlg);
    expect(pack).toBeInvalid();
    expect(within(dlg).getByText(/^Use Strip of 10 tablets/)).toBeInTheDocument();
    expect(patches(calls)).toHaveLength(0);
  });

  it("refuses an MRP under ₹21 or not a number, and sends nothing", async () => {
    const { calls } = mockProductsApi();
    await mountProducts();
    const dlg = await openAlpha();
    type(mrpInput(dlg), "15");
    expect(within(dlg).getByText("Cannot compute yet")).toBeInTheDocument();
    await save(dlg);
    expect(within(dlg).getByText(/MRP must be ₹21 or more/)).toBeInTheDocument();
    type(mrpInput(dlg), "abc");
    await save(dlg);
    expect(within(dlg).getByText(/MRP must be a number/)).toBeInTheDocument();
    expect(patches(calls)).toEqual([]);
  });

  it("a change of 25% or less saves at once, without the confirm flag", async () => {
    const { calls } = mockProductsApi({
      by: (c) =>
        c.method === "PATCH"
          ? json(200, { product: product("alpha", { name: "Alpha 500", mrpPaise: 65000 }) })
          : undefined,
    });
    await mountProducts();
    const dlg = await openAlpha();
    type(mrpInput(dlg), "650");
    await save(dlg);
    expect(screen.queryByText(/That is more than 25%/)).not.toBeInTheDocument();
    expect(patches(calls)).toEqual([
      {
        method: "PATCH",
        path: "/api/admin/products/alpha",
        body: { expectedUpdatedAt: UPDATED_AT, mrpPaise: 65000 },
      },
    ]);
  });

  it("asks before a change over 25%, and sends the confirm flag only after Change MRP", async () => {
    const { calls } = mockProductsApi({
      by: (c) =>
        c.method === "PATCH"
          ? json(200, { product: product("alpha", { name: "Alpha 500", mrpPaise: 90000 }) })
          : undefined,
    });
    await mountProducts();
    const dlg = await openAlpha();
    type(mrpInput(dlg), "900");
    await save(dlg);
    const confirm = screen.getByRole("dialog", {
      name: "Change MRP from ₹630 to ₹900? That is more than 25%.",
    });
    expect(patches(calls)).toEqual([]);
    fireEvent.click(within(confirm).getByRole("button", { name: "Go back" }));
    expect(patches(calls)).toEqual([]);
    await save(dlg);
    fireEvent.click(
      within(screen.getByRole("dialog", { name: /Change MRP from/ })).getByRole("button", {
        name: "Change MRP",
      }),
    );
    await flush();
    expect(patches(calls).map((c) => c.body)).toEqual([
      { expectedUpdatedAt: UPDATED_AT, mrpPaise: 90000, confirmLargeMrpChange: true },
    ]);
  });
});

describe("a pack label that changes the strips", () => {
  it("asks with both packs and prices, and sends the confirm flag only after Change the pack", async () => {
    const { calls } = mockProductsApi({
      by: (c) =>
        c.method === "PATCH"
          ? json(200, { product: product("alpha", { name: "Alpha 500" }) })
          : undefined,
    });
    await mountProducts();
    const dlg = await openAlpha();
    type(within(dlg).getByLabelText("Pack"), "Strip of 15 tablets");
    await save(dlg);
    const ask = screen.getByRole("dialog", {
      name: "Change the pack from Strip of 10 tablets to Strip of 15 tablets?",
    });
    expect(ask).toHaveTextContent("MRP ₹630. Pack of 3 strips (30 tablets) at ₹1,323");
    expect(ask).toHaveTextContent("MRP ₹630. Pack of 2 strips (30 tablets) at ₹882");
    expect(patches(calls)).toEqual([]);
    fireEvent.click(within(ask).getByRole("button", { name: "Change the pack" }));
    await flush();
    expect(patches(calls).map((c) => c.body)).toEqual([
      {
        expectedUpdatedAt: UPDATED_AT,
        packLabel: "Strip of 15 tablets",
        confirmLargeMrpChange: true,
      },
    ]);
  });

  it("asks when only the tablets in a strip change, since customers are shown them", async () => {
    const { calls } = mockProductsApi();
    await mountProducts();
    const dlg = await openAlpha();
    type(within(dlg).getByLabelText("Pack"), "Strip of 14 tablets");
    await save(dlg);
    const ask = screen.getByRole("dialog", { name: /^Change the pack from/ });
    expect(ask).toHaveTextContent("Pack of 3 strips (30 tablets) at ₹1,323");
    expect(ask).toHaveTextContent("Pack of 3 strips (42 tablets) at ₹1,323");
    expect(patches(calls)).toEqual([]);
  });
});

describe("MRP spellings", () => {
  it("'630.00' and '630.0' are the same MRP: no edit, Save stays off, no discard question", async () => {
    mockProductsApi();
    await mountProducts();
    const dlg = await openAlpha();
    for (const same of ["630.00", "630.0", "\u20b9630"]) {
      type(mrpInput(dlg), same);
      expect(within(dlg).getByRole("button", { name: "Save changes" })).toBeDisabled();
    }
    fireEvent.click(within(dlg).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("refuses more than two decimals with a field message, and sends nothing", async () => {
    const { calls } = mockProductsApi();
    await mountProducts();
    const dlg = await openAlpha();
    type(mrpInput(dlg), "630.001");
    await save(dlg);
    expect(within(dlg).getByText(/MRP must be a number/)).toBeInTheDocument();
    expect(patches(calls)).toEqual([]);
  });

  it("a server confirm_required opens the MRP question, and Change MRP sends the flag", async () => {
    let first = true;
    const { calls } = mockProductsApi({
      by: (c) => {
        if (c.method !== "PATCH") return undefined;
        if (first) {
          first = false;
          return json(409, { error: "confirm_required" });
        }
        return json(200, { product: product("alpha", { name: "Alpha 500", mrpPaise: 65000 }) });
      },
    });
    await mountProducts();
    const dlg = await openAlpha();
    type(mrpInput(dlg), "650"); // under 25%: the client sends no flag, the server disagrees
    await save(dlg);
    const ask = screen.getByRole("dialog", { name: /Change MRP from/ });
    fireEvent.click(within(ask).getByRole("button", { name: "Change MRP" }));
    await flush();
    expect(patches(calls).map((c) => c.body)).toEqual([
      { expectedUpdatedAt: UPDATED_AT, mrpPaise: 65000 },
      { expectedUpdatedAt: UPDATED_AT, mrpPaise: 65000, confirmLargeMrpChange: true },
    ]);
  });
});

describe("a server-demanded confirm", () => {
  it("is forgotten when the MRP is edited again", async () => {
    let n = 0;
    const { calls } = mockProductsApi({
      by: (c) => {
        if (c.method !== "PATCH") return undefined;
        n += 1;
        return n === 1
          ? json(409, { error: "confirm_required" })
          : json(200, { product: product("alpha", { name: "Alpha 500", mrpPaise: 66000 }) });
      },
    });
    await mountProducts();
    const dlg = await openAlpha();
    type(mrpInput(dlg), "650");
    await save(dlg);
    fireEvent.click(
      within(screen.getByRole("dialog", { name: /Change MRP from/ })).getByRole("button", {
        name: "Go back",
      }),
    );
    type(mrpInput(dlg), "660");
    await save(dlg);
    expect(patches(calls).map((c) => c.body)).toEqual([
      { expectedUpdatedAt: UPDATED_AT, mrpPaise: 65000 },
      { expectedUpdatedAt: UPDATED_AT, mrpPaise: 66000 },
    ]);
  });
});

describe("saving once", () => {
  it("a second Save while the first is in flight sends nothing", async () => {
    let release!: (r: Response) => void;
    const { calls } = mockProductsApi({
      by: (c) =>
        c.method === "PATCH"
          ? (new Promise<Response>((r) => (release = r)) as unknown as Response)
          : undefined,
    });
    await mountProducts();
    const dlg = await openAlpha();
    type(within(dlg).getByLabelText("Name"), "Mine");
    fireEvent.click(within(dlg).getByRole("button", { name: "Save changes" }));
    fireEvent.submit(dlg.querySelector("form")!);
    await flush();
    expect(patches(calls)).toHaveLength(1);
    await act(async () => release(json(200, { product: product("alpha", { name: "Mine" }) })));
  });

  it("edits that change nothing once tidied leave Save off and close without a question", async () => {
    mockProductsApi();
    await mountProducts();
    const dlg = await openAlpha();
    type(within(dlg).getByLabelText("Name"), " Alpha\u00a0500 ");
    type(within(dlg).getByLabelText("Pack"), "Strip of 10 tablets\u00a0");
    expect(within(dlg).getByRole("button", { name: "Save changes" })).toBeDisabled();
    fireEvent.click(within(dlg).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("pasted spaces", () => {
  it("turns no-break and thin spaces into a normal space before sending", async () => {
    const { calls } = mockProductsApi({
      by: (c) =>
        c.method === "PATCH"
          ? json(200, { product: product("alpha", { name: "Alpha XR 500" }) })
          : undefined,
    });
    await mountProducts();
    const dlg = await openAlpha();
    type(within(dlg).getByLabelText("Name"), "\u00a0Alpha\u2009XR\u00a0500 ");
    type(within(dlg).getByLabelText("Strength 1"), "750\u202fmg");
    await save(dlg);
    expect(patches(calls)[0]!.body).toEqual({
      expectedUpdatedAt: UPDATED_AT,
      name: "Alpha XR 500",
      composition: [{ ingredient: "Metformin", strength: "750 mg" }],
    });
  });
});

describe("saving", () => {
  it("sends only the fields that changed, and closes with a saved note", async () => {
    const saved = product("alpha", { name: "Alpha 500 XR" });
    const { calls } = mockProductsApi({
      by: (c) => (c.method === "PATCH" ? json(200, { product: saved }) : undefined),
    });
    await mountProducts();
    const dlg = await openAlpha();
    expect(within(dlg).getByRole("button", { name: "Save changes" })).toBeDisabled();
    type(within(dlg).getByLabelText("Name"), "Alpha 500 XR");
    type(within(dlg).getByLabelText("Ingredient 1"), "Metformin hydrochloride");
    await save(dlg);
    expect(patches(calls)[0]!.body).toEqual({
      expectedUpdatedAt: UPDATED_AT,
      name: "Alpha 500 XR",
      composition: [{ ingredient: "Metformin hydrochloride", strength: "500 mg" }],
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Alpha 500 XR saved.");
    expect(within(bodyRows()[0]!).getByText("Alpha 500 XR")).toBeInTheDocument();
  });

  it("edits the composition: add and remove an ingredient", async () => {
    mockProductsApi();
    await mountProducts();
    const dlg = await openAlpha();
    fireEvent.click(within(dlg).getByRole("button", { name: "Add ingredient" }));
    expect(within(dlg).getByLabelText("Ingredient 2")).toBeInTheDocument();
    fireEvent.click(within(dlg).getByRole("button", { name: "Remove ingredient 2" }));
    expect(within(dlg).queryByLabelText("Ingredient 2")).not.toBeInTheDocument();
    expect(within(dlg).getByRole("button", { name: "Remove ingredient 1" })).toBeDisabled();
  });

  it("checks the required fields before sending", async () => {
    const { calls } = mockProductsApi();
    await mountProducts();
    const dlg = await openAlpha();
    type(within(dlg).getByLabelText("Name"), " ");
    type(within(dlg).getByLabelText("Strength 1"), "");
    await save(dlg);
    expect(within(dlg).getByText("Enter the product name.")).toBeInTheDocument();
    expect(within(dlg).getByText("Strength needed.")).toBeInTheDocument();
    expect(patches(calls)).toEqual([]);
  });

  it("asks before closing with unsaved edits, and closes freely without them", async () => {
    mockProductsApi();
    await mountProducts();
    let dlg = await openAlpha();
    fireEvent.click(within(dlg).getByRole("button", { name: "Close panel (Esc)" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    dlg = await openAlpha();
    type(within(dlg).getByLabelText("Name"), "Changed");
    fireEvent.click(within(dlg).getByRole("button", { name: "Cancel" }));
    const ask = screen.getByRole("dialog", { name: "Discard your changes?" });
    fireEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
    expect(screen.getByRole("dialog", { name: "Alpha 500" })).toBeInTheDocument();
    fireEvent.click(within(dlg).getByRole("button", { name: "Cancel" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Discard your changes?" })).getByRole("button", {
        name: "Discard changes",
      }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("hiding from the panel", () => {
  it("the edit panel's own switch asks too, when saving", async () => {
    const { calls } = mockProductsApi();
    await mountProducts();
    const dlg = await openAlpha();
    fireEvent.click(within(dlg).getByRole("switch", { name: "Active in the store" }));
    await save(dlg);
    expect(patches(calls)).toEqual([]);
    expect(
      screen.getByRole("dialog", { name: "Hide Alpha 500 from the store?" }),
    ).toBeInTheDocument();
  });
});

describe("the server's refusals", () => {
  const refuse = (status: number, error: string, headers?: Record<string, string>) =>
    mockProductsApi({
      by: (c) => (c.method === "PATCH" ? json(status, { error }, headers) : undefined),
    });

  it("claims_not_allowed names the field and the wording", async () => {
    refuse(400, "claims_not_allowed");
    await mountProducts();
    const dlg = await openAlpha();
    type(within(dlg).getByLabelText("Name"), "Sugar cure 500");
    await save(dlg);
    expect(within(dlg).getByRole("alert")).toHaveTextContent(
      'The name makes a claim the store cannot make ("cure"). Reword it and try again.',
    );
    expect(within(dlg).getByLabelText("Name")).toBeInvalid();
    expect(screen.getByRole("dialog", { name: "Alpha 500" })).toBeInTheDocument();
  });

  it("claims_not_allowed in a composition line names the composition", async () => {
    refuse(400, "claims_not_allowed");
    await mountProducts();
    const dlg = await openAlpha();
    type(within(dlg).getByLabelText("Strength 1"), "100% effective");
    await save(dlg);
    expect(within(dlg).getByRole("alert")).toHaveTextContent(/^The composition makes a claim/);
    // The whole group is marked, not only the alert.
    expect(within(dlg).getByLabelText("Ingredient 1")).toBeInvalid();
    expect(within(dlg).getByLabelText("Strength 1")).toBeInvalid();
  });

  it("a save after Keep editing sends the old updatedAt and is refused as stale again", async () => {
    const { calls } = mockProductsApi({
      by: (c) => (c.method === "PATCH" ? json(409, { error: "stale" }) : undefined),
    });
    await mountProducts();
    const dlg = await openAlpha();
    type(within(dlg).getByLabelText("Name"), "Mine");
    await save(dlg);
    fireEvent.click(within(dlg).getByRole("button", { name: "Keep editing" }));
    await save(dlg);
    expect(
      patches(calls).map((c) => (c.body as { expectedUpdatedAt: string }).expectedUpdatedAt),
    ).toEqual([UPDATED_AT, UPDATED_AT]);
    expect(within(dlg).getByRole("alert")).toHaveTextContent(/changed since you opened it/);
  });

  it("stale keeps the typed edits until the staff member chooses to discard them", async () => {
    mockProductsApi({
      by: (c) => (c.method === "PATCH" ? json(409, { error: "stale" }) : undefined),
    });
    await mountProducts();
    const dlg = await openAlpha();
    type(within(dlg).getByLabelText("Name"), "Mine");
    await save(dlg);
    expect(within(dlg).getByRole("alert")).toHaveTextContent(/your edits here will be lost/);
    fireEvent.click(within(dlg).getByRole("button", { name: "Keep editing" }));
    expect(within(dlg).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(dlg).getByLabelText("Name")).toHaveValue("Mine");
  });

  it("stale asks for a reload, which fetches the list again and shows the new version", async () => {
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
    const dlg = await openAlpha();
    type(within(dlg).getByLabelText("Name"), "Mine");
    await save(dlg);
    expect(within(dlg).getByRole("alert")).toHaveTextContent("changed since you opened it");
    list = [
      product("alpha", { name: "Alpha 500 (theirs)", updatedAt: "2026-12-16T08:00:00.000Z" }),
      ...ROWS.slice(1),
    ];
    const before = calls.filter((c) => c.method === "GET").length;
    fireEvent.click(within(dlg).getByRole("button", { name: "Discard my edits and reload" }));
    await flush();
    expect(calls.filter((c) => c.method === "GET").length).toBeGreaterThan(before);
    const fresh = screen.getByRole("dialog", { name: "Alpha 500 (theirs)" });
    expect(within(fresh).getByLabelText("Name")).toHaveValue("Alpha 500 (theirs)");
    expect(within(fresh).queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    [409, "last_active_product", /last active product of a live therapy area/],
    [400, "invalid_request", /Remove any hidden characters/],
    [409, "no_change", /Nothing was changed/],
    [404, "not_found", /no longer exists/],
    [429, "rate_limited", /Too many changes/],
    [403, "forbidden", /role cannot edit products/],
    [500, "server", /could not be saved/],
    [400, "constructor", /could not be saved/], // an inherited property name is not a known code
  ])("%s %s is said in words, and the panel stays open", async (status, error, words) => {
    refuse(status, error);
    await mountProducts();
    const dlg = await openAlpha();
    type(within(dlg).getByLabelText("Name"), "Changed");
    await save(dlg);
    expect(within(dlg).getByRole("alert")).toHaveTextContent(words);
    expect(within(dlg).getByLabelText("Name")).toHaveValue("Changed");
  });

  it("a lost connection keeps the edits and says so", async () => {
    mockProductsApi({
      by: (c) => {
        if (c.method === "PATCH") throw new TypeError("offline");
        return undefined;
      },
    });
    await mountProducts();
    const dlg = await openAlpha();
    type(within(dlg).getByLabelText("Name"), "Changed");
    await save(dlg);
    expect(within(dlg).getByRole("alert")).toHaveTextContent(/Check your connection/);
  });
});
