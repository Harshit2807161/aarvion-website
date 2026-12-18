"use client";

import { useRef, useState, type FormEvent } from "react";
import { findSlugClaims, findStaffCopyClaims } from "@/lib/claims";
import type { ProductCreateBody, StaffProductRow } from "@/server/catalogue/admin";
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

type Photo = {
  id: number;
  name: string;
  src: string | null;
  status: "uploading" | "done" | "failed";
  error?: string;
};
let nextId = 1;

/**
 * The Add product panel: everything `POST /api/admin/products` wants (a product is created
 * inactive; staff switch it on from the table). The slug follows the name until it is edited and
 * is fixed once a photo is up, because the photos are stored under it. At least one photo is
 * required. An empty MRP is sent as `null` (the server's default price), and the 25% MRP question
 * does not apply: there is no earlier price. Schedule H and H1 force "Prescription required".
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
  const [f, setF] = useState({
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
  });
  const [composition, setComposition] = useState([{ ingredient: "", strength: "" }]);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [cutout, setCutout] = useState<Photo | null>(null);
  const slugTouched = useRef(false);
  const familyTouched = useRef(false);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((p) => ({ ...p, [k]: v }));
  const rxForced = f.schedule === "H" || f.schedule === "H1";
  const slugOk = SLUG_RE.test(f.slug) && f.slug.length <= 64;
  const slugLocked = photos.length > 0 || cutout !== null;
  const dirty =
    Object.values(f).some((v, i) => v !== Object.values(INITIAL)[i]) ||
    composition.some((c) => c.ingredient || c.strength) ||
    slugLocked;
  const requestClose = () => (dirty ? setAsking(true) : onClose());

  const setName = (name: string) =>
    setF((p) => {
      const slug = slugTouched.current || slugLocked ? p.slug : slugOf(name);
      return { ...p, name, slug, family: familyTouched.current ? p.family : slug };
    });

  const upload = async (file: File, kind: "photo" | "cutout") => {
    const id = nextId++;
    const put = (it: Photo) =>
      kind === "photo"
        ? setPhotos((p) =>
            p.some((x) => x.id === id) ? p.map((x) => (x.id === id ? it : x)) : [...p, it],
          )
        : setCutout(it);
    const base = { id, name: file.name, src: null };
    if (!TYPES.includes(file.type))
      return put({ ...base, status: "failed", error: COPY.badType(file.name) });
    if (file.size > MAX_BYTES)
      return put({ ...base, status: "failed", error: COPY.tooBig(file.name) });
    put({ ...base, status: "uploading" });
    const res = await adminFetch<{ image: { src: string } }>(
      `/api/admin/products/${f.slug}/photos?kind=${kind}`,
      { method: "POST", raw: file },
    );
    if (res.ok) return put({ ...base, status: "done", src: res.data.image.src });
    const errors: Record<string, string> = COPY.uploadErrors;
    put({
      ...base,
      status: "failed",
      error:
        res.error === "busy"
          ? COPY.busy(res.retryAfterSec)
          : Object.hasOwn(errors, res.error)
            ? errors[res.error]!
            : failureText(res),
    });
  };

  const done = photos.filter((p) => p.status === "done");
  const uploading = photos.some((p) => p.status === "uploading") || cutout?.status === "uploading";
  const mrp = f.mrp.trim() === "" ? null : parseMrp(f.mrp);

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
    if (tidy(f.marketer) === "") e.marketer = COPY.errMarketer;
    if (mrp && !mrp.ok) e.mrp = mrp.error;
    if (done.length === 0) e.photos = COPY.errPhoto;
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
    mrpPaise: mrp && mrp.ok ? mrp.paise : null,
    schedule: f.schedule,
    rxRequired: rxForced || f.rx,
    manufacturer: tidy(f.maker) || null,
    marketer: tidy(f.marketer),
    images: done.map((p) => p.src!),
    cutout: cutout?.status === "done" ? cutout.src : null,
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
    const slugHit = findSlugClaims([b.slug, b.familySlug])[0];
    if (slugHit !== undefined)
      return { key: "slug", text: COPY.claims(COPY.createFieldNames.slug, slugHit) };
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
    if (res.error === "slug_taken") setErrs({ slug: errors.slug_taken! });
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
    extra?: { hint?: string; max?: number; full?: boolean },
  ) => (
    <div className={`field${extra?.full ? " full" : ""}${errs[k] ? " invalid" : ""}`}>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="input"
        value={f[k] as string}
        maxLength={extra?.max}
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
                maxLength={80}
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
                maxLength={64}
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
                maxLength={64}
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
            {text("variant", COPY.variant, "pc-variant", { hint: COPY.variantHint, max: 20 })}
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
            {text("dosageForm", COPY.form, "pc-form-type", { max: 40 })}
            {text("packLabel", COPY.pack, "pc-pack", { hint: COPY.packHint, max: 40 })}
          </div>

          <div className="field">
            <span className="lbl" id="pc-comp-l">
              {COPY.composition}
            </span>
            <div role="group" aria-labelledby="pc-comp-l">
              {composition.map((c, i) => (
                <div className="comp-row" key={i}>
                  <div className={`field${errs[`ingredient${i}`] ? " invalid" : ""}`}>
                    <label className="sr-only" htmlFor={`pc-ing-${i}`}>
                      {COPY.ingredient(i + 1)}
                    </label>
                    <input
                      id={`pc-ing-${i}`}
                      className="input"
                      value={c.ingredient}
                      placeholder={COPY.ingredientHint}
                      autoComplete="off"
                      onChange={(e) =>
                        setComposition((p) =>
                          p.map((x, j) => (j === i ? { ...x, ingredient: e.target.value } : x)),
                        )
                      }
                      {...invalid(`ingredient${i}`)}
                    />
                    {err(`ingredient${i}`)}
                  </div>
                  <div className={`field${errs[`strength${i}`] ? " invalid" : ""}`}>
                    <label className="sr-only" htmlFor={`pc-str-${i}`}>
                      {COPY.strength(i + 1)}
                    </label>
                    <input
                      id={`pc-str-${i}`}
                      className="input"
                      value={c.strength}
                      placeholder={COPY.strengthHint}
                      autoComplete="off"
                      onChange={(e) =>
                        setComposition((p) =>
                          p.map((x, j) => (j === i ? { ...x, strength: e.target.value } : x)),
                        )
                      }
                      {...invalid(`strength${i}`)}
                    />
                    {err(`strength${i}`)}
                  </div>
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
                  onChange={(e) => set("mrp", e.target.value)}
                  {...invalid("mrp")}
                />
              </div>
              <span className="hint">{COPY.mrpOptionalHint}</span>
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
            {text("maker", COPY.maker, "pc-maker", { max: 120 })}
            {text("marketer", COPY.marketer, "pc-marketer", { max: 120 })}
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
                  <button
                    type="button"
                    className="btn sm ghost"
                    aria-label={COPY.removePhoto(photos.indexOf(p) + 1)}
                    onClick={() => setPhotos((q) => q.filter((x) => x.id !== p.id))}
                  >
                    {COPY.remove}
                  </button>
                </li>
              ))}
            </ul>
            {!slugOk && <span className="hint">{COPY.slugFirst}</span>}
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
                  for (const file of files) await upload(file, "photo");
                })();
              }}
            />
            <span className="lbl">{COPY.cutoutHeading}</span>
            {cutout && (
              <div className="pd-cutout">
                <span className="pd-photo-name">{cutout.name}</span>
                {cutout.status === "failed" && (
                  <span className="pd-photo-err" role="alert">
                    {cutout.error}
                  </span>
                )}
                <button type="button" className="btn sm ghost" onClick={() => setCutout(null)}>
                  {COPY.removeCutout}
                </button>
              </div>
            )}
            <label className="btn sm pd-file" htmlFor="pc-cut">
              {cutout ? COPY.replaceCutout : COPY.addCutout}
            </label>
            <input
              id="pc-cut"
              type="file"
              className="sr-only"
              accept={TYPES.join(",")}
              aria-label={cutout ? COPY.replaceCutout : COPY.addCutout}
              disabled={!slugOk}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void upload(file, "cutout");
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
              onChange={(e) => set("source", e.target.value as ImageSource)}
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

const INITIAL = {
  name: "",
  slug: "",
  family: "",
  variant: "",
  category: "",
  dosageForm: "",
  packLabel: "",
  mrp: "",
  schedule: "H",
  rx: true,
  maker: "",
  marketer: "",
  source: "aarvion",
};
