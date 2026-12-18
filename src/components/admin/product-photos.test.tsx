import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ROWS,
  UPDATED_AT,
  flush,
  json,
  mockProductsApi,
  mountProducts,
  type Call,
} from "../../../tests/helpers/admin-products";
import { mockPathname } from "../../../tests/helpers/navigation-mocks";

/** The photo editor: upload, reorder, the image source, and the swap flow (Task D20). */
const bodyRows = () => screen.getAllByRole("row").slice(1);
const SEED = { src: "/products/bemptor/aaaaaaaa.webp", width: 10, height: 10, alt: "old" };
const media = (n: number, cut = false) =>
  `/media/products/bemptor/${cut ? "cutout-" : ""}0000000${n}.webp`;
const detail = (over = {}) => ({
  ...ROWS[1]!,
  images: [SEED],
  cutout: null,
  schedule: "H",
  rxRequired: true,
  ...over,
});

const file = (name: string, type = "image/png", bytes = 10) =>
  new File([new Uint8Array(bytes)], name, { type });
const posts = (c: Call[]) => c.filter((x) => x.method === "POST");
const puts = (c: Call[]) => c.filter((x) => x.method === "PUT");

/** Answers uploads with a stored path per file name, and the detail read. */
function api(extra: (c: Call) => Response | undefined = () => undefined, d = detail()) {
  let n = 0;
  return mockProductsApi({
    by: (c) => {
      const custom = extra(c);
      if (custom) return custom;
      if (c.method === "GET" && c.path === "/api/admin/products/bemptor")
        return json(200, { product: d });
      if (c.method === "PUT")
        return json(200, { product: { ...d, imageSource: "aarvion", needsPhotoSwap: false } });
      if (c.method === "POST" && c.path.includes("/photos")) {
        n += 1;
        const cut = c.path.includes("kind=cutout");
        return json(201, { image: { src: media(n, cut), width: 800, height: 800 } });
      }
      return undefined;
    },
  });
}

async function open() {
  fireEvent.click(
    within(bodyRows()[1]!).getByRole("button", { name: "Change photos of Bemptor 180" }),
  );
  await flush();
  return screen.getByRole("dialog", { name: "Photos of Bemptor 180" });
}
async function add(dlg: HTMLElement, files: File[], label = "Add photos") {
  const input = within(dlg).getByLabelText(label) as HTMLInputElement;
  fireEvent.change(input, { target: { files } });
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-18T09:00:00Z") });
  mockPathname.value = "/admin/products";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the swap flow", () => {
  it("adding a real photo sets Aarvion's pack", async () => {
    const { calls } = api();
    await mountProducts();
    const dlg = await open();
    expect(within(dlg).getByLabelText("Photos show")).toHaveValue("win2age");
    await add(dlg, [file("front.png")]);
    expect(within(dlg).getByLabelText("Photos show")).toHaveValue("aarvion");
    fireEvent.click(within(dlg).getByRole("button", { name: "Save photos" }));
    await flush();
    expect(puts(calls)[0]).toEqual({
      method: "PUT",
      path: "/api/admin/products/bemptor/images",
      body: {
        expectedUpdatedAt: UPDATED_AT,
        images: [media(1)],
        cutout: null,
        imageSource: "aarvion",
      },
    });
  });

  it("after the save the row is Aarvion's and the swap flag and count clear", async () => {
    api((c) =>
      c.method === "PUT"
        ? json(200, {
            product: { ...detail(), imageSource: "aarvion", needsPhotoSwap: false, images: [] },
          })
        : undefined,
    );
    await mountProducts();
    const swap = screen.getByRole("button", { name: /Needs photo swap/ });
    expect(swap).toHaveTextContent("2");
    const dlg = await open();
    await add(dlg, [file("front.png")]);
    fireEvent.click(within(dlg).getByRole("button", { name: "Save photos" }));
    await flush();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(swap).toHaveTextContent("1");
    expect(within(bodyRows()[1]!).getByText("Aarvion pack")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Bemptor 180 photos saved.");
  });

  it("a choice made by hand is kept when photos are added", async () => {
    api();
    await mountProducts();
    const dlg = await open();
    fireEvent.change(within(dlg).getByLabelText("Photos show"), { target: { value: "unbranded" } });
    await add(dlg, [file("front.png")]);
    expect(within(dlg).getByLabelText("Photos show")).toHaveValue("unbranded");
  });
});

describe("the swap banner says what the photos are", () => {
  it.each([
    [
      "placeholder",
      "This product shows a placeholder image. Add photos of Aarvion's own pack, then save.",
    ],
    [
      "win2age",
      "These photos show a Win2Age pack. Replace them with photos of Aarvion's own pack.",
    ],
    [
      "unbranded",
      "These photos show an unbranded pack. Replace them with photos of Aarvion's own pack.",
    ],
  ] as const)("%s", async (imageSource, sentence) => {
    const rows = [ROWS[0]!, { ...ROWS[1]!, imageSource, needsPhotoSwap: true }, ROWS[2]!];
    mockProductsApi({
      rows,
      by: (c) =>
        c.method === "GET" && c.path === "/api/admin/products/bemptor"
          ? json(200, { product: { ...detail(), imageSource } })
          : undefined,
    });
    await mountProducts();
    const dlg = await open();
    expect(within(dlg).getByText(sentence)).toBeInTheDocument();
  });

  it("an Aarvion-pack product shows no banner", async () => {
    const rows = [
      ROWS[0]!,
      { ...ROWS[1]!, imageSource: "aarvion" as const, needsPhotoSwap: false },
      ROWS[2]!,
    ];
    mockProductsApi({
      rows,
      by: (c) =>
        c.method === "GET" && c.path === "/api/admin/products/bemptor"
          ? json(200, { product: detail({ imageSource: "aarvion" }) })
          : undefined,
    });
    await mountProducts();
    const dlg = await open();
    expect(within(dlg).queryByText(/Replace them|Add photos of Aarvion/)).not.toBeInTheDocument();
  });
});

describe("uploading", () => {
  it("uploads several photos in order and a cutout as its own kind", async () => {
    const { calls } = api();
    await mountProducts();
    const dlg = await open();
    await add(dlg, [file("a.png"), file("b.webp", "image/webp")]);
    await add(dlg, [file("cut.png")], "Add cutout");
    expect(posts(calls).map((c) => c.path)).toEqual([
      "/api/admin/products/bemptor/photos?kind=photo",
      "/api/admin/products/bemptor/photos?kind=photo",
      "/api/admin/products/bemptor/photos?kind=cutout",
    ]);
    fireEvent.click(within(dlg).getByRole("button", { name: "Save photos" }));
    await flush();
    expect(puts(calls)[0]!.body).toMatchObject({
      images: [media(1), media(2)],
      cutout: media(3, true),
    });
  });

  it("refuses a file over 4 MiB or of another type before any upload", async () => {
    const { calls } = api();
    await mountProducts();
    const dlg = await open();
    await add(dlg, [
      file("huge.png", "image/png", 4 * 1024 * 1024 + 1),
      file("doc.pdf", "application/pdf"),
    ]);
    expect(
      within(dlg).getByText("huge.png is over 4 MB. Export a smaller image."),
    ).toBeInTheDocument();
    expect(within(dlg).getByText("doc.pdf is not a JPG, PNG or WebP image.")).toBeInTheDocument();
    expect(posts(calls)).toEqual([]);
  });

  it.each([
    [413, "payload_too_large", /over 4 MB/],
    [415, "unsupported_type", /not a JPG, PNG or WebP/],
    [400, "corrupt", /could not be read/],
    [400, "animated", /moving image/],
    [400, "too_many_pixels", /25 megapixels/],
  ])("says what a %s %s upload means", async (status, error, words) => {
    api((c) => (c.method === "POST" ? json(status, { error }) : undefined));
    await mountProducts();
    const dlg = await open();
    await add(dlg, [file("front.png")]);
    expect(within(dlg).getByText(words)).toBeInTheDocument();
    expect(within(dlg).getByRole("button", { name: "Save photos" })).toBeDisabled();
  });

  it("a busy image queue says how long to wait, and Try again uploads the file again", async () => {
    let busy = true;
    const { calls } = api((c) =>
      c.method === "POST" && busy
        ? json(503, { error: "busy" }, { "Retry-After": "5" })
        : undefined,
    );
    await mountProducts();
    const dlg = await open();
    await add(dlg, [file("front.png")]);
    expect(within(dlg).getByText(/busy.*5 seconds/)).toBeInTheDocument();
    busy = false;
    fireEvent.click(within(dlg).getByRole("button", { name: "Try again" }));
    await flush();
    expect(posts(calls)).toHaveLength(2);
    expect(within(dlg).queryByText(/busy/)).not.toBeInTheDocument();
    expect(within(dlg).getByRole("button", { name: "Save photos" })).toBeEnabled();
  });
});

describe("the list", () => {
  it("reorders with the buttons, removes, and stops at 6", async () => {
    const { calls } = api((c) =>
      c.method === "PUT" ? json(200, { product: detail({ imageSource: "aarvion" }) }) : undefined,
    );
    await mountProducts();
    const dlg = await open();
    await add(dlg, [file("a.png"), file("b.png"), file("c.png")]);
    fireEvent.click(within(dlg).getByRole("button", { name: "Move photo 3 up" }));
    fireEvent.click(within(dlg).getByRole("button", { name: "Move photo 1 down" }));
    fireEvent.click(within(dlg).getByRole("button", { name: "Remove photo 3" }));
    fireEvent.click(within(dlg).getByRole("button", { name: "Save photos" }));
    await flush();
    expect(puts(calls)[0]!.body).toMatchObject({ images: [media(3), media(1)] });
    cleanup();
    api();
    await mountProducts();
    const dlg2 = await open();
    await add(
      dlg2,
      Array.from({ length: 7 }, (_, i) => file(`p${i}.png`)),
    );
    expect(within(dlg2).getAllByRole("listitem")).toHaveLength(6);
    expect(within(dlg2).getByText("A product holds up to 6 photos.")).toBeInTheDocument();
  });

  it("shows the catalogue's own photos read-only, and wants at least one new photo", async () => {
    api();
    await mountProducts();
    const dlg = await open();
    expect(within(dlg).getByText(/come with the catalogue and are replaced/)).toBeInTheDocument();
    expect(within(dlg).getByRole("button", { name: "Save photos" })).toBeDisabled();
  });
});

describe("a stale save keeps the uploads", () => {
  it("re-reads the product, keeps the uploaded photos and lets staff save again", async () => {
    let stale = true;
    const { calls } = api((c) => {
      if (c.method === "PUT" && stale) {
        stale = false;
        return json(409, { error: "stale" });
      }
      if (c.method === "GET" && c.path === "/api/admin/products/bemptor" && !stale)
        return json(200, { product: detail({ updatedAt: "2026-12-18T08:00:00.000Z" }) });
      return undefined;
    });
    await mountProducts();
    const dlg = await open();
    await add(dlg, [file("front.png")]);
    fireEvent.click(within(dlg).getByRole("button", { name: "Save photos" }));
    await flush();
    expect(within(dlg).getByRole("alert")).toHaveTextContent(/uploaded photos are kept/);
    expect(within(dlg).getByRole("img", { name: "Photo 1" })).toBeInTheDocument();
    fireEvent.click(within(dlg).getByRole("button", { name: "Save photos" }));
    await flush();
    expect(
      puts(calls).map((c) => (c.body as { expectedUpdatedAt: string }).expectedUpdatedAt),
    ).toEqual([UPDATED_AT, "2026-12-18T08:00:00.000Z"]);
  });
});

describe("after a stale save", () => {
  const OTHER = "/media/products/bemptor/0000000a.webp";
  const fresh = (extra = {}) => ({
    ...detail({ updatedAt: "2026-12-18T08:00:00.000Z" }),
    images: [{ src: OTHER, width: 8, height: 8, alt: "theirs" }],
    ...extra,
  });

  it("shows the photos someone else saved meanwhile, beside the kept uploads", async () => {
    let stale = true;
    api((c) => {
      if (c.method === "PUT" && stale) {
        stale = false;
        return json(409, { error: "stale" });
      }
      if (c.method === "GET" && c.path === "/api/admin/products/bemptor" && !stale)
        return json(200, { product: fresh() });
      return undefined;
    });
    await mountProducts();
    const dlg = await open();
    await add(dlg, [file("front.png")]);
    fireEvent.click(within(dlg).getByRole("button", { name: "Save photos" }));
    await flush();
    expect(within(dlg).getByText(/Saved by someone else meanwhile/)).toBeInTheDocument();
    expect(dlg.querySelector(`img[src='${OTHER}']`)).not.toBeNull();
    expect(within(dlg).getByRole("img", { name: "Photo 1" })).toBeInTheDocument();
  });

  it("Try again after a failed re-read keeps the uploads", async () => {
    let phase: "first" | "stale" | "reread-fails" | "ok" = "first";
    api((c) => {
      if (c.method === "PUT") {
        phase = "reread-fails";
        return json(409, { error: "stale" });
      }
      if (c.method === "GET" && c.path === "/api/admin/products/bemptor" && phase !== "first") {
        if (phase === "reread-fails") return json(500, { error: "server" });
        return json(200, { product: fresh({ images: [] }) });
      }
      return undefined;
    });
    await mountProducts();
    const dlg = await open();
    await add(dlg, [file("front.png")]);
    fireEvent.click(within(dlg).getByRole("button", { name: "Save photos" }));
    await flush();
    phase = "ok";
    fireEvent.click(within(dlg).getByRole("button", { name: "Try again" }));
    await flush();
    expect(within(dlg).getByRole("img", { name: "Photo 1" })).toBeInTheDocument();
  });
});

describe("while a file is going up", () => {
  const slow = () => {
    let release!: (r: Response) => void;
    const wait = new Promise<Response>((r) => (release = r));
    return {
      wait,
      done: () => release(json(201, { image: { src: media(1), width: 8, height: 8 } })),
    };
  };

  it("a photo removed mid-upload stays removed when its answer lands", async () => {
    const up = slow();
    api((c) => (c.method === "POST" ? (up.wait as unknown as Response) : undefined));
    await mountProducts();
    const dlg = await open();
    await add(dlg, [file("front.png")]);
    fireEvent.click(within(dlg).getByRole("button", { name: "Remove photo 1" }));
    await act(async () => up.done());
    expect(within(dlg).queryAllByRole("listitem")).toHaveLength(0);
  });

  it("closing during the first upload asks first", async () => {
    const up = slow();
    api((c) => (c.method === "POST" ? (up.wait as unknown as Response) : undefined));
    await mountProducts();
    const dlg = await open();
    await add(dlg, [file("front.png")]);
    fireEvent.click(within(dlg).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("dialog", { name: "Discard your changes?" })).toBeInTheDocument();
  });
});

describe("progress and recovery", () => {
  it("says what is uploading in a status line, then how many photos are ready", async () => {
    let release!: (r: Response) => void;
    const wait = new Promise<Response>((r) => (release = r));
    api((c) => (c.method === "POST" ? (wait as unknown as Response) : undefined));
    await mountProducts();
    const dlg = await open();
    await add(dlg, [file("front.png")]);
    expect(within(dlg).getByRole("status")).toHaveTextContent("Uploading front.png…");
    await act(async () => release(json(201, { image: { src: media(1), width: 8, height: 8 } })));
    expect(within(dlg).getByRole("status")).toHaveTextContent("1 photo ready");
  });

  it("a failed read of the product offers Try again", async () => {
    let fail = true;
    api((c) =>
      c.method === "GET" && c.path === "/api/admin/products/bemptor" && fail
        ? json(500, { error: "server" })
        : undefined,
    );
    await mountProducts();
    const dlg = await open();
    expect(within(dlg).getByRole("alert")).toHaveTextContent(/could not be loaded/);
    fail = false;
    fireEvent.click(within(dlg).getByRole("button", { name: "Try again" }));
    await flush();
    expect(within(dlg).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("the cutout input is named for what it does, and the label dims at the limit", async () => {
    api();
    await mountProducts();
    const dlg = await open();
    await add(dlg, [file("cut.png")], "Add cutout");
    expect(within(dlg).getByLabelText("Replace cutout")).toBeInTheDocument();
    await add(
      dlg,
      Array.from({ length: 6 }, (_, i) => file(`p${i}.png`)),
    );
    expect(dlg.querySelector("label[for='pp-add']")).toHaveClass("off");
  });
});

describe("saving", () => {
  it.each([
    [409, "stale", /changed while you were working/],
    [400, "image_missing", /no longer stored/],
    [400, "invalid_image", /does not belong to this product/],
  ])("words a %s %s", async (status, error, words) => {
    api((c) => (c.method === "PUT" ? json(status, { error }) : undefined));
    await mountProducts();
    const dlg = await open();
    await add(dlg, [file("front.png")]);
    fireEvent.click(within(dlg).getByRole("button", { name: "Save photos" }));
    await flush();
    expect(within(dlg).getByRole("alert")).toHaveTextContent(words);
  });

  it("asks before closing with unsaved photos", async () => {
    api();
    await mountProducts();
    const dlg = await open();
    await add(dlg, [file("front.png")]);
    fireEvent.click(within(dlg).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("dialog", { name: "Discard your changes?" })).toBeInTheDocument();
  });

  it("returns focus to the button that opened it", async () => {
    api();
    await mountProducts();
    const btn = within(bodyRows()[1]!).getByRole("button", {
      name: "Change photos of Bemptor 180",
    });
    btn.focus();
    const dlg = await open();
    document.body.focus();
    fireEvent.click(within(dlg).getByRole("button", { name: "Close panel (Esc)" }));
    expect(btn).toHaveFocus();
  });
});
