import { expect, test } from "@playwright/test";
import { onePagePdf, samplePng, signInByApi, uploadRxFile } from "./helpers/rx-api";

/**
 * Preview smoke for the prescription upload against the built server (`pnpm build && pnpm start`,
 * FILE_STORE=memory): a PNG and a one-page PDF each go staging → PUT → finalise → list → file. The
 * PDF path proves the worker-thread check (pdf-lib, loaded at run time) works in the production
 * build, which unit and int tests cannot. The API helpers live in `helpers/rx-api.ts`.
 */
test("a PNG and a one-page PDF upload end to end against the built server", async ({
  page,
  baseURL,
}) => {
  const origin = new URL(baseURL!).origin;
  const ip = `198.51.100.${1 + Math.floor(Math.random() * 254)}`;
  const request = page.request;
  await signInByApi(request, origin, ip);

  const png = await samplePng();
  const image = await uploadRxFile(request, origin, ip, png);
  expect(image).toMatchObject({ kind: "image", status: "under_review" });
  const pdf = await uploadRxFile(request, origin, ip, onePagePdf());
  expect(pdf).toMatchObject({ kind: "pdf", status: "under_review" });

  const list = (await (await request.get("/api/prescriptions")).json()) as {
    items: { id: string }[];
  };
  expect(list.items.map((i) => i.id)).toEqual([pdf.id, image.id]);

  for (const [rx, type] of [
    [image, "image/webp"],
    [pdf, "application/pdf"],
  ] as const) {
    const file = await request.get(`/api/prescriptions/${rx.id}/file`);
    expect(file.status()).toBe(200);
    expect(file.headers()["content-type"]).toBe(type);
    expect(file.headers()["x-content-type-options"]).toBe("nosniff");
    expect(file.headers()["content-security-policy"]).toContain("sandbox");
  }
});
