"use client";

import { useRef, useState, type FormEvent } from "react";
import { findSlugClaims, findStaffCopyClaims } from "@/lib/claims";
import type { ProductCreateBody, StaffProductRow } from "@/server/catalogue/admin";
import { readPack } from "@/server/catalogue/pricing";
import type { Category, ImageSource } from "@/server/catalogue/schema";
import { adminFetch } from "./admin-api";
import { ADMIN_COPY } from "./admin-copy";
import { Confirm, Panel, failureText, parseMrp, tidy } from "./product-parts";

const COPY = ADMIN_COPY.products;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_BYTES = 4 * 1024 * 1024; // the server's photo limit, checked before upload
const TYPES = ["image/jpeg", "image/png", "image/webp"];
const SCHEDULES = ["H", "H1", "G", "OTC"] as const;
const SOURCES = [
  "aarvion",
  "win2age",
  "unbranded",
  "placeholder",
] as const satisfies readonly ImageSource[];

const slugOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);

const INITIAL = {
  name: "",
  slug: "",
  family: "",
  variant: "",
  category: "",
  dosageForm: "",
  packLabel: "",
  mrp: "",
  schedule: "H" as (typeof SCHEDULES)[number],
  rx: true,
  maker: "",
  marketer: "",
  source: "aarvion" as ImageSource,
};

type Photo = {
  id: number;
  name: string;
  src: string | null;
  status: "uploading" | "done" | "failed";
  file?: File; // kept while failed, so Try again needs no new choice
  error?: string;
};
let nextId = 1;

/**
 * The Add product panel over `POST /api/admin/products` (the product starts inactive). The slug
 * follows the name until edited and is fixed once a photo is up (photos are stored under it); one
 * photo is required; an empty MRP is sent as `null` (the server's default) and the 25% question
 * does not apply to a new product; Schedule H and H1 force Prescription required.
 */
export function ProductCreate({
  categories,
  onClose,
  onAdded,
}: {
  categories: readonly Category[];
  onClose: () => void;
  onAdded: (row: StaffProductRow, message: string) => void;
}) {
  const [f, setF] = useState(INITIAL);
  const [composition, setComposition] = useState([{ ingredient: "", strength: "" }]);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const slugTouched = useRef(false);
  const checkedSlug = useRef(""); // the slug last found free
  const removed = useRef(new Set<number>()); // photos removed while their upload was in flight
  const [checking, setChecking] = useState(false); // the slug is being checked
  const [mrpNa, setMrpNa] = useState(false);
  const sourceTouched = useRef(false); // the photo source was chosen by hand
  const familyTouched = useRef(false);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((p) => ({ ...p, [k]: v }));
  const rxForced = f.schedule === "H" || f.schedule === "H1";
  const slugOk = SLUG_RE.test(f.slug) && f.slug.length <= 64;
  // A photo that failed to upload holds nothing under the slug, so it does not lock it.
  const slugLocked = photos.some((p) => p.status !== "failed") || checking;
  const dirty =
    JSON.stringify(f) !== JSON.stringify(INITIAL) ||
    composition.some((c) => c.ingredient || c.strength) ||
    slugLocked ||
    mrpNa;
  const requestClose = () => (dirty ? setAsking(true) : onClose());

  const setName = (name: string) =>
    setF((p) => {
      const slug = slugTouched.current || slugLocked ? p.slug : slugOf(name);
      return { ...p, name, slug, family: familyTouched.current ? p.family : slug };
    });

  const upload = async (file: File) => {
    const id = nextId++;
    const put = (it: Photo) =>
      removed.current.has(id)
        ? undefined
        : setPhotos((p) =>
            p.some((x) => x.id === id) ? p.map((x) => (x.id === id ? it : x)) : [...p, it],
          );
    const base = { id, name: file.name, src: null };
    const fail = (error: string) => put({ ...base, status: "failed", error, file });
    if (!TYPES.includes(file.type)) return fail(COPY.badType(file.name));
    if (file.size > MAX_BYTES) return fail(COPY.tooBig(file.name));
    put({ ...base, status: "uploading" });
    const res = await adminFetch<{ image: { src: string } }>(
      `/api/admin/products/${f.slug}/photos?kind=photo`,
      { method: "POST", raw: file },
    );
    if (res.ok) {
      // A real photo ends the placeholder (as in the photo editor); another source chosen by hand stays.
      setF((p) =>
        p.source === "placeholder" || !sourceTouched.current ? { ...p, source: "aarvion" } : p,
      );
      return put({ ...base, status: "done", src: res.data.image.src });
    }
    const errors: Record<string, string> = COPY.uploadErrors;
    fail(
      res.error === "busy"
        ? COPY.busy(res.retryAfterSec)
        : Object.hasOwn(errors, res.error)
          ? errors[res.error]!
          : failureText(res),
    );
  };

  /** Is the slug free? Only a 404 says so; a 5xx or no answer is an error and nothing uploads. */
  const slugFree = async (): Promise<boolean> => {
    if (checkedSlug.current === f.slug) return true;
    setChecking(true);
    const res = await adminFetch(`/api/admin/products/${f.slug}`);
    setChecking(false);
    if (res.ok) setErrs((e) => ({ ...e, slug: COPY.createErrors.slug_taken }));
    else if (res.status !== 404) setFailure(COPY.slugCheckFailed);
    else {
      checkedSlug.current = f.slug;
      return true;
    }
    return false;
  };

  const retry = (p: Photo) => {
    setPhotos((q) => q.filter((x) => x.id !== p.id));
    void upload(p.file!);
  };

  const done = photos.filter((p) => p.status === "done");
  const uploading = photos.some((p) => p.status === "uploading");
  const mrp = mrpNa ? null : parseMrp(f.mrp);

  const check = (): boolean => {
    const e: Record<string, string> = {};
    if (tidy(f.name) === "") e.name = COPY.errName;
    if (!slugOk) e.slug = COPY.errSlug;
    if (!SLUG_RE.test(f.family)) e.family = COPY.errSlug;
    if (f.category === "") e.category = COPY.errArea;
    composition.forEach((c, i) => {
      if (tidy(c.ingredient) === "") e[`ingredient${i}`] = COPY.errIngredient;
      if (tidy(c.strength) === "") e[`strength${i}`] = COPY.errStrength;
    });
    if (tidy(f.dosageForm) === "") e.dosageForm = COPY.errForm;
    if (tidy(f.packLabel) === "") e.packLabel = COPY.errPack;
    else if (!readPack(tidy(f.packLabel))) e.packLabel = COPY.errPackStrip;
    if (tidy(f.marketer) === "") e.marketer = COPY.errMarketer;
    if (mrp && !mrp.ok) e.mrp = mrp.error;
    if (done.length === 0 && f.source !== "placeholder") e.photos = COPY.errPhoto;
    setErrs(e);
    if (Object.keys(e).length > 0)
      queueMicrotask(() =>
        form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
      );
    return Object.keys(e).length === 0;
  };

  const body = (): ProductCreateBody => ({
    slug: f.slug,
    name: tidy(f.name),
    familySlug: f.family,
    variantLabel: tidy(f.variant) || null,
    category: f.category as Category["slug"],
    composition: composition.map((c) => ({
      ingredient: tidy(c.ingredient),
      strength: tidy(c.strength),
    })),
    dosageForm: tidy(f.dosageForm),
    packLabel: tidy(f.packLabel),
    mrpPaise: mrp && mrp.ok ? mrp.paise : null, // null: the server's default price
    schedule: f.schedule,
    rxRequired: rxForced || f.rx,
    manufacturer: tidy(f.maker) || null,
    marketer: tidy(f.marketer),
    images: done.map((p) => p.src!),
    cutout: null, // added later in the photo editor
    imageSource: f.source,
  });

  /** Which text field the server's claims screen refused: asks the same lists again. */
  const claimField = (b: ProductCreateBody): { key: string; text: string } => {
    const texts: [string, (string | null)[]][] = [
      ["name", [b.name]],
      ["variant", [b.variantLabel]],
      ["dosageForm", [b.dosageForm]],
      ["packLabel", [b.packLabel]],
      ["maker", [b.manufacturer]],
      ["marketer", [b.marketer]],
      ["composition", b.composition.flatMap((c) => [c.ingredient, c.strength])],
    ];
    const names: Record<string, string> = {
      name: ADMIN_COPY.products.fieldNames.name,
      variant: COPY.createFieldNames.variantLabel,
      dosageForm: COPY.fieldNames.dosageForm,
      packLabel: COPY.fieldNames.packLabel,
      maker: COPY.createFieldNames.manufacturer,
      marketer: COPY.createFieldNames.marketer,
      composition: COPY.fieldNames.composition,
    };
    for (const [key, t] of texts) {
      const hit = findStaffCopyClaims(t)[0];
      if (hit !== undefined) return { key, text: COPY.claims(names[key]!, hit) };
    }
    for (const [key, slug, label] of [
      ["slug", b.slug, COPY.createFieldNames.slug],
      ["family", b.familySlug, COPY.createFieldNames.familySlug],
    ] as const) {
      const hit = findSlugClaims([slug])[0];
      if (hit !== undefined) return { key, text: COPY.claims(label, hit) };
    }
    return { key: "", text: COPY.claimsUnknown };
  };

  const send = async () => {
    if (busy || uploading || !check()) return;
    setBusy(true);
    setFailure(null);
    const b = body();
    const res = await adminFetch<{ product: StaffProductRow }>("/api/admin/products", {
      method: "POST",
      body: b,
    });
    setBusy(false);
    if (res.ok) return onAdded(res.data.product, COPY.added(res.data.product.name));
    if (res.error === "claims_not_allowed") {
      const c = claimField(b);
      if (c.key) setErrs({ [c.key]: c.text });
      return setFailure(c.text);
    }
    const errors: Record<string, string> = COPY.createErrors;
    if (res.error === "slug_taken") {
      // Another product took it meanwhile: the photos were stored under it, so they go, and the
      // slug unlocks for a different one.
      const had = photos.length > 0;
      setPhotos([]);
      checkedSlug.current = "";
      setErrs({ slug: errors.slug_taken! });
      return setFailure(had ? COPY.slugTakenCleared : errors.slug_taken!);
    }
    setFailure(Object.hasOwn(errors, res.error) ? errors[res.error]! : failureText(res));
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send();
  };

  const invalid = (k: string) =>
    errs[k] ? { "aria-invalid": true, "aria-describedby": `pc-${k}-e` } : {};
  const err = (k: string) => (
    <span className="err" id={`pc-${k}-e`}>
      {errs[k]}
    </span>
  );
  const text = (
    k: keyof typeof f,
    label: string,
    id: string,
    extra?: { hint?: string; full?: boolean },
  ) => (
    <div className={`field${extra?.full ? " full" : ""}${errs[k] ? " invalid" : ""}`}>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="input"
        value={f[k] as string}
        autoComplete="off"
        onChange={(e) => set(k, e.target.value as never)}
        {...invalid(k)}
      />
      {extra?.hint && <span className="hint">{extra.hint}</span>}
      {err(k)}
    </div>
  );

  return (
    <>
      <Panel
        title={COPY.add}
        sub={COPY.addSub}
        onClose={requestClose}
        foot={
          <>
            <button type="button" className="btn ghost" onClick={requestClose}>
              {COPY.cancel}
            </button>
            <button
              type="submit"
              form="pc-form"
              className="btn primary"
              disabled={busy || uploading}
            >
              {busy ? COPY.saving : COPY.addSave}
            </button>
          </>
        }
      >
        <form id="pc-form" ref={form} noValidate onSubmit={onSubmit} className="pd-form">
          {failure && (
            <div className="signout-error" role="alert">
              <span>{failure}</span>
            </div>
          )}
          <div className="form-grid">
            <div className={`field full${errs.name ? " invalid" : ""}`}>
              <label htmlFor="pc-name">{COPY.name}</label>
              <input
                id="pc-name"
                className="input"
                value={f.name}
                autoComplete="off"
                data-autofocus
                onChange={(e) => setName(e.target.value)}
                {...invalid("name")}
              />
              {err("name")}
            </div>
            <div className={`field${errs.slug ? " invalid" : ""}`}>
              <label htmlFor="pc-slug">{COPY.slug}</label>
              <input
                id="pc-slug"
                className="input"
                value={f.slug}
                autoComplete="off"
                disabled={slugLocked}
                onChange={(e) => {
                  slugTouched.current = true;
                  setF((p) => ({
                    ...p,
                    slug: e.target.value,
                    family: familyTouched.current ? p.family : e.target.value,
                  }));
                }}
                {...invalid("slug")}
              />
              <span className="hint">{COPY.slugHint}</span>
              {err("slug")}
            </div>
            <div className={`field${errs.family ? " invalid" : ""}`}>
              <label htmlFor="pc-family">{COPY.family}</label>
              <input
                id="pc-family"
                className="input"
                value={f.family}
                autoComplete="off"
                onChange={(e) => {
                  familyTouched.current = true;
                  set("family", e.target.value);
                }}
                {...invalid("family")}
              />
              <span className="hint">{COPY.familyHint}</span>
              {err("family")}
            </div>
            {text("variant", COPY.variant, "pc-variant", { hint: COPY.variantHint })}
            <div className={`field${errs.category ? " invalid" : ""}`}>
              <label htmlFor="pc-area">{COPY.area}</label>
              <select
                id="pc-area"
                className="select"
                value={f.category}
                onChange={(e) => set("category", e.target.value)}
                {...invalid("category")}
              >
                <option value="">{COPY.chooseArea}</option>
                {categories.map((c) => (
                  <option key={c.slug} value={c.slug}>
                    {c.name}
                  </option>
                ))}
              </select>
              {err("category")}
            </div>
            {text("dosageForm", COPY.form, "pc-form-type")}
            {text("packLabel", COPY.pack, "pc-pack", { hint: COPY.packHint })}
          </div>

          <div className="field">
            <span className="lbl" id="pc-comp-l">
              {COPY.composition}
            </span>
            <div role="group" aria-labelledby="pc-comp-l">
              {composition.map((c, i) => (
                <div className="comp-row" key={i}>
                  {(["ingredient", "strength"] as const).map((k) => (
                    <div key={k} className={`field${errs[`${k}${i}`] ? " invalid" : ""}`}>
                      <label className="sr-only" htmlFor={`pc-${k}-${i}`}>
                        {k === "ingredient" ? COPY.ingredient(i + 1) : COPY.strength(i + 1)}
                      </label>
                      <input
                        id={`pc-${k}-${i}`}
                        className="input"
                        value={c[k]}
                        placeholder={k === "ingredient" ? COPY.ingredientHint : COPY.strengthHint}
                        autoComplete="off"
                        onChange={(e) =>
                          setComposition((p) =>
                            p.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)),
                          )
                        }
                        {...invalid(`${k}${i}`)}
                      />
                      {err(`${k}${i}`)}
                    </div>
                  ))}
                  <button
                    type="button"
                    className="btn ghost icon-only"
                    aria-label={COPY.removeIngredient(i + 1)}
                    disabled={composition.length < 2}
                    onClick={() => setComposition((p) => p.filter((_, j) => j !== i))}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
            <button
              type="button"
              className="btn sm"
              disabled={composition.length >= 6}
              onClick={() => setComposition((p) => [...p, { ingredient: "", strength: "" }])}
            >
              {COPY.addIngredient}
            </button>
          </div>

          <div className="form-grid">
            <div className={`field${errs.mrp ? " invalid" : ""}`}>
              <label htmlFor="pc-mrp">{COPY.mrp}</label>
              <div className="input-affix">
                <span aria-hidden="true">₹</span>
                <input
                  id="pc-mrp"
                  className="input"
                  inputMode="decimal"
                  autoComplete="off"
                  value={f.mrp}
                  disabled={mrpNa}
                  onChange={(e) => set("mrp", e.target.value)}
                  {...invalid("mrp")}
                />
              </div>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={mrpNa}
                  onChange={(e) => setMrpNa(e.target.checked)}
                />
                {COPY.mrpNa}
              </label>
              {err("mrp")}
            </div>
            <div className="field">
              <label htmlFor="pc-sch">{COPY.schedule}</label>
              <select
                id="pc-sch"
                className="select"
                value={f.schedule}
                onChange={(e) => {
                  const schedule = e.target.value as (typeof SCHEDULES)[number];
                  setF((p) => ({
                    ...p,
                    schedule,
                    rx: schedule === "H" || schedule === "H1" ? true : p.rx,
                  }));
                }}
              >
                {SCHEDULES.map((s) => (
                  <option key={s} value={s}>
                    {COPY.schedules[s]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field full">
              <label className="check-row" htmlFor="pc-rx">
                <input
                  id="pc-rx"
                  type="checkbox"
                  checked={rxForced || f.rx}
                  disabled={rxForced}
                  onChange={(e) => set("rx", e.target.checked)}
                />
                {COPY.rx}
              </label>
              <span className="hint">{rxForced ? COPY.rxForced : COPY.rxOptional}</span>
            </div>
            {text("maker", COPY.maker, "pc-maker")}
            {text("marketer", COPY.marketer, "pc-marketer")}
          </div>

          <div className={`field${errs.photos ? " invalid" : ""}`}>
            <span className="lbl" id="pc-photos-l">
              {COPY.photosHeading}
            </span>
            <ul className="pd-photos" aria-labelledby="pc-photos-l">
              {photos.map((p) => (
                <li key={p.id}>
                  <span className="pd-photo-name">
                    {p.status === "uploading" ? COPY.uploading(p.name) : p.name}
                  </span>
                  {p.status === "failed" && (
                    <span className="pd-photo-err" role="alert">
                      {p.error}
                    </span>
                  )}
                  {p.status === "failed" && p.file && (
                    <button type="button" className="btn sm" onClick={() => retry(p)}>
                      {COPY.tryAgain}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn sm ghost"
                    aria-label={COPY.removePhoto(photos.indexOf(p) + 1)}
                    onClick={() => {
                      removed.current.add(p.id);
                      setPhotos((q) => q.filter((x) => x.id !== p.id));
                    }}
                  >
                    {COPY.remove}
                  </button>
                </li>
              ))}
            </ul>
            {!slugOk && <span className="hint">{COPY.slugFirst}</span>}
            {f.source === "placeholder" && done.length === 0 && (
              <span className="hint">{COPY.placeholderNote}</span>
            )}
            <label className="btn sm pd-file" htmlFor="pc-add">
              {COPY.addPhotos}
            </label>
            <input
              id="pc-add"
              type="file"
              className="sr-only"
              accept={TYPES.join(",")}
              multiple
              aria-label={COPY.addPhotos}
              disabled={!slugOk || photos.length >= 6}
              onChange={(e) => {
                const files = [...(e.target.files ?? [])].slice(0, 6 - photos.length);
                e.target.value = "";
                void (async () => {
                  // Photos are stored under the slug even when a product already has it, so a
                  // taken slug is found first (see `slugFree`).
                  if (!(await slugFree())) return;
                  for (const file of files) await upload(file);
                })();
              }}
            />
            {err("photos")}
          </div>
          <div className="field">
            <label htmlFor="pc-source">{COPY.sourceLabel}</label>
            <select
              id="pc-source"
              className="select"
              value={f.source}
              onChange={(e) => {
                sourceTouched.current = true;
                set("source", e.target.value as ImageSource);
              }}
            >
              {SOURCES.map((s) => (
                <option key={s} value={s}>
                  {COPY.sources[s]}
                </option>
              ))}
            </select>
          </div>
        </form>
      </Panel>
      {asking && (
        <Confirm
          title={COPY.discardTitle}
          body={COPY.discardBody}
          ok={COPY.discardOk}
          back={COPY.keepEditing}
          danger
          onYes={() => {
            setAsking(false);
            onClose();
          }}
          onNo={() => setAsking(false)}
        />
      )}
    </>
  );
}
