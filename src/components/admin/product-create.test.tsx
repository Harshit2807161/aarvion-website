import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import {
  flush,
  json,
  mockProductsApi,
  mountProducts,
  product,
  type Call,
} from "../../../tests/helpers/admin-products";
import { mockPathname } from "../../../tests/helpers/navigation-mocks";
import { ADMIN_COPY } from "./admin-copy";

/** The Add product panel (Task D20 part D). */
const MEDIA = "/media/products/vildage-m-50-1000/0000000";
const posts = (c: Call[], p: string) => c.filter((x) => x.method === "POST" && x.path === p);
const file = (name = "front.png", type = "image/png", bytes = 10) =>
  new File([new Uint8Array(bytes)], name, { type });
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

function api(extra: (c: Call) => Response | undefined = () => undefined) {
  let n = 0;
  return mockProductsApi({
    by: (c) => {
      const custom = extra(c);
      if (custom) return custom;
      if (c.method === "GET" && /^\/api\/admin\/products\/[^/?]+$/.test(c.path))
        return json(404, { error: "not_found" }); // the slug is free
      if (c.method === "POST" && c.path.includes("/photos")) {
        n += 1;
        const cut = c.path.includes("kind=cutout");
        const src = `/media/products/vildage-m-50-1000/${cut ? "cutout-" : ""}0000000${n}.webp`;
        return json(201, { image: { src, width: 8, height: 8 } });
      }
      if (c.method === "POST" && c.path === "/api/admin/products")
        return json(201, {
          product: product("vildage-m-50-1000", { name: "Vildage-M 50/1000", active: false }),
        });
      return undefined;
    },
  });
}

async function open() {
  fireEvent.click(screen.getByRole("button", { name: "Add product" }));
  await flush();
  return screen.getByRole("dialog", { name: "Add product" });
}
async function addPhoto(dlg: HTMLElement, f = file(), label = "Add photos") {
  fireEvent.change(within(dlg).getByLabelText(label), { target: { files: [f] } });
  await flush();
}
/** Fills every required field with plain values. */
async function fill(dlg: HTMLElement) {
  type(within(dlg).getByLabelText("Name"), "Vildage-M 50/1000");
  type(within(dlg).getByLabelText("Therapy area"), "diabetology");
  type(within(dlg).getByLabelText("Ingredient 1"), "Vildagliptin");
  type(within(dlg).getByLabelText("Strength 1"), "50 mg");
  type(within(dlg).getByLabelText("Dosage form"), "Film-coated tablet");
  type(within(dlg).getByLabelText("Pack"), "Strip of 15 tablets");
  type(within(dlg).getByLabelText("Marketer"), "Aarvion Pharmaceuticals");
  await addPhoto(dlg);
}
const submit = async (dlg: HTMLElement) => {
  fireEvent.click(within(dlg).getByRole("button", { name: "Add product" }));
  await flush();
};

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-18T09:00:00Z") });
  mockPathname.value = "/admin/products";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the form", () => {
  it("makes the slug and family from the name until they are edited, and locks the slug once a photo is up", async () => {
    api();
    await mountProducts();
    const dlg = await open();
    type(within(dlg).getByLabelText("Name"), "Vildage-M 50/1000");
    expect(within(dlg).getByLabelText("Slug")).toHaveValue("vildage-m-50-1000");
    expect(within(dlg).getByLabelText("Family slug")).toHaveValue("vildage-m-50-1000");
    type(within(dlg).getByLabelText("Slug"), "vildage-custom");
    type(within(dlg).getByLabelText("Name"), "Vildage-M 50/1000 XR");
    expect(within(dlg).getByLabelText("Slug")).toHaveValue("vildage-custom");
    await addPhoto(dlg);
    expect(within(dlg).getByLabelText("Slug")).toBeDisabled();
  });

  it("photos need a valid slug first", async () => {
    api();
    await mountProducts();
    const dlg = await open();
    expect(within(dlg).getByLabelText("Add photos")).toBeDisabled();
    type(within(dlg).getByLabelText("Slug"), "Bad Slug!");
    expect(within(dlg).getByLabelText("Add photos")).toBeDisabled();
  });

  it("Schedule H and H1 force Prescription required", async () => {
    api();
    await mountProducts();
    const dlg = await open();
    const rx = within(dlg).getByLabelText("Prescription required");
    type(within(dlg).getByLabelText("Schedule"), "OTC");
    expect(rx).toBeEnabled();
    fireEvent.click(rx);
    expect(rx).not.toBeChecked();
    type(within(dlg).getByLabelText("Schedule"), "H1");
    expect(rx).toBeChecked();
    expect(rx).toBeDisabled();
  });
});

describe("saving", () => {
  it("sends the body the server wants, with no MRP confirm for a new product, and adds the row", async () => {
    const { calls } = api();
    await mountProducts();
    const dlg = await open();
    await fill(dlg);
    type(within(dlg).getByLabelText("MRP (₹ per pack)"), "404.50");
    await submit(dlg);
    expect(screen.queryByRole("dialog", { name: /Change MRP/ })).not.toBeInTheDocument();
    expect(posts(calls, "/api/admin/products")[0]!.body).toEqual({
      slug: "vildage-m-50-1000",
      name: "Vildage-M 50/1000",
      familySlug: "vildage-m-50-1000",
      variantLabel: null,
      category: "diabetology",
      composition: [{ ingredient: "Vildagliptin", strength: "50 mg" }],
      dosageForm: "Film-coated tablet",
      packLabel: "Strip of 15 tablets",
      mrpPaise: 40450,
      schedule: "H",
      rxRequired: true,
      manufacturer: null,
      marketer: "Aarvion Pharmaceuticals",
      images: [`${MEDIA}1.webp`],
      cutout: null,
      imageSource: "aarvion",
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Vildage-M 50/1000 added. It is inactive");
    expect(
      screen.getAllByRole("row").some((r) => /Vildage-M 50\/1000/.test(r.textContent ?? "")),
    ).toBe(true);
  });

  it("an empty MRP is sent as null (the server's default price)", async () => {
    const { calls } = api();
    await mountProducts();
    const dlg = await open();
    await fill(dlg);
    await submit(dlg);
    expect(posts(calls, "/api/admin/products")[0]!.body).toMatchObject({ mrpPaise: null });
  });

  it("checks the required fields and sends nothing", async () => {
    const { calls } = api();
    await mountProducts();
    const dlg = await open();
    await submit(dlg);
    for (const words of [
      "Enter the product name.",
      "Enter the slug: lowercase letters, digits and hyphens.",
      "Choose a therapy area.",
      "Ingredient needed.",
      "Strength needed.",
      "Enter the dosage form.",
      "Enter the pack, for example Strip of 10 tablets.",
      "Enter the marketer.",
      "Add at least one photo of the pack.",
    ])
      expect(within(dlg).getAllByText(words).length).toBeGreaterThan(0);
    expect(posts(calls, "/api/admin/products")).toEqual([]);
  });

  it("refuses a bad MRP", async () => {
    const { calls } = api();
    await mountProducts();
    const dlg = await open();
    await fill(dlg);
    type(within(dlg).getByLabelText("MRP (₹ per pack)"), "15");
    await submit(dlg);
    expect(within(dlg).getByText(/MRP must be ₹21 or more/)).toBeInTheDocument();
    expect(posts(calls, "/api/admin/products")).toEqual([]);
  });

  it("a second Add while the first is in flight sends nothing", async () => {
    let release!: (r: Response) => void;
    const { calls } = api((c) =>
      c.method === "POST" && c.path === "/api/admin/products"
        ? (new Promise<Response>((r) => (release = r)) as unknown as Response)
        : undefined,
    );
    await mountProducts();
    const dlg = await open();
    await fill(dlg);
    await submit(dlg);
    fireEvent.submit(dlg.querySelector("form")!);
    await flush();
    expect(posts(calls, "/api/admin/products")).toHaveLength(1);
    await act(async () =>
      release(json(201, { product: product("vildage-m-50-1000", { active: false }) })),
    );
  });
});

describe("a slug that is taken", () => {
  it("is found before any photo goes up", async () => {
    const { calls } = api((c) =>
      c.method === "GET" && c.path === "/api/admin/products/vildage-m-50-1000"
        ? json(200, { product: product("vildage-m-50-1000") })
        : undefined,
    );
    await mountProducts();
    const dlg = await open();
    type(within(dlg).getByLabelText("Name"), "Vildage-M 50/1000");
    await addPhoto(dlg);
    expect(posts(calls, "/api/admin/products/vildage-m-50-1000/photos?kind=photo")).toEqual([]);
    expect(within(dlg).getByLabelText("Slug")).toBeInvalid();
    expect(within(dlg).getByLabelText("Slug")).toBeEnabled();
    expect(within(dlg).getByText(/already used by another product/)).toBeInTheDocument();
  });

  it("a 409 slug_taken at Add clears the photos and unlocks the slug, saying why", async () => {
    api((c) =>
      c.method === "POST" && c.path === "/api/admin/products"
        ? json(409, { error: "slug_taken" })
        : undefined,
    );
    await mountProducts();
    const dlg = await open();
    await fill(dlg);
    expect(within(dlg).getByLabelText("Slug")).toBeDisabled();
    await submit(dlg);
    expect(within(dlg).getByLabelText("Slug")).toBeEnabled();
    expect(within(dlg).getByLabelText("Slug")).toBeInvalid();
    expect(within(dlg).queryAllByRole("listitem")).toHaveLength(0);
    expect(within(dlg).getByRole("alert")).toHaveTextContent(/photos you added were removed/);
  });
});

describe("the server's refusals", () => {
  const refuse = (status: number, error: string) =>
    api((c) =>
      c.method === "POST" && c.path === "/api/admin/products" ? json(status, { error }) : undefined,
    );

  it("409 slug_taken marks the slug", async () => {
    refuse(409, "slug_taken");
    await mountProducts();
    const dlg = await open();
    await fill(dlg);
    await submit(dlg);
    expect(within(dlg).getByLabelText("Slug")).toBeInvalid();
    expect(within(dlg).getByRole("alert")).toHaveTextContent(/slug is already used/);
  });

  it("400 claims_not_allowed names the field, in any text field", async () => {
    refuse(400, "claims_not_allowed");
    await mountProducts();
    const dlg = await open();
    await fill(dlg);
    type(within(dlg).getByLabelText("Marketer"), "Best price Pharma");
    await submit(dlg);
    expect(within(dlg).getByRole("alert")).toHaveTextContent(/^The marketer makes a claim/);
    expect(within(dlg).getByLabelText("Marketer")).toBeInvalid();
  });

  it("400 claims_not_allowed in the slug says the slug", async () => {
    refuse(400, "claims_not_allowed");
    await mountProducts();
    const dlg = await open();
    await fill(dlg);
    type(within(dlg).getByLabelText("Slug"), "cure-sugar-50");
    await submit(dlg);
    expect(within(dlg).getByRole("alert")).toHaveTextContent(/^The slug makes a claim/);
  });

  it.each([
    [400, "image_missing", /no longer stored/],
    [400, "invalid_image", /does not belong to this product/],
    [400, "rx_rule", /always need a prescription/],
    [400, "invalid_request", /not allowed/],
    [429, "rate_limited", /Too many changes/],
    [403, "forbidden", /role cannot edit/],
  ])("words a %s %s and keeps the form", async (status, error, words) => {
    refuse(status, error);
    await mountProducts();
    const dlg = await open();
    await fill(dlg);
    await submit(dlg);
    expect(within(dlg).getByRole("alert")).toHaveTextContent(words);
    expect(within(dlg).getByLabelText("Name")).toHaveValue("Vildage-M 50/1000");
  });
});

describe("closing", () => {
  it("returns focus to the Add product button, and asks first when something was typed", async () => {
    api();
    await mountProducts();
    const btn = screen.getByRole("button", { name: "Add product" });
    btn.focus();
    let dlg = await open();
    document.body.focus();
    fireEvent.click(within(dlg).getByRole("button", { name: "Close panel (Esc)" }));
    expect(btn).toHaveFocus();
    dlg = await open();
    type(within(dlg).getByLabelText("Name"), "X");
    fireEvent.click(within(dlg).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("dialog", { name: "Discard your changes?" })).toBeInTheDocument();
  });

  it("uses no claim in its words", async () => {
    api();
    await mountProducts();
    await open();
    const text = (document.body.textContent ?? "").replace(/therapy areas?/gi, "");
    expect(findClaims(text)).toEqual([]);
    const strings: string[] = [];
    const walk = (v: unknown) => {
      if (typeof v === "string") strings.push(v);
      else if (typeof v === "function") strings.push(String((v as (a: string) => unknown)("Name")));
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(ADMIN_COPY.products);
    expect(strings.flatMap((s) => findClaims(s.replace(/therapy areas?/gi, "")))).toEqual([]);
  });
});
