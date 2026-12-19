"use client";

import { useRef, useState, type FormEvent } from "react";
import { formatRupees } from "@/lib/format/rupees";
import { mrpNeedsConfirm, packNeedsConfirm } from "@/server/admin/rules";
import type { ProductEditBody, StaffProductRow } from "@/server/catalogue/admin";
import { packText, readPack } from "@/server/catalogue/pricing";
import type { Category } from "@/server/catalogue/schema";
import { adminFetch, type AdminResult } from "./admin-api";
import { ADMIN_COPY } from "./admin-copy";
import {
  Confirm,
  Panel,
  claimsFailure,
  failureText,
  mrpText,
  parseMrp,
  priceText,
  tidy,
  unitOf,
} from "./product-parts";

const COPY = ADMIN_COPY.products;
const MAX_INGREDIENTS = 6; // ProductEditBody.composition

type Line = { ingredient: string; strength: string };
type Form = {
  name: string;
  packLabel: string;
  dosageForm: string;
  category: string;
  composition: Line[];
  mrp: string;
  active: boolean;
};
type Ask = "mrp" | "hide" | "discard";

/** A question's row: the MRP, the whole pack it makes and that pack's price. */
const wasNow = (mrpPaise: number, label: string) =>
  COPY.wasNow(
    formatRupees(mrpPaise),
    packText(label, unitOf(mrpPaise, label)?.stripsPerPack ?? 1),
    priceText(mrpPaise, label),
  );

const formOf = (r: StaffProductRow): Form => ({
  name: r.name,
  packLabel: r.packLabel,
  dosageForm: r.dosageForm,
  category: r.category,
  composition: r.composition.map((c) => ({ ...c })),
  mrp: mrpText(r.mrpPaise),
  active: r.active,
});

/**
 * The edit panel of one product: name, pack, dosage form, therapy area, composition, MRP and whether
 * it is active. It sends only the fields that changed (`PATCH`), with the `updatedAt` the
 * row had when it was opened. A 409 `stale` keeps the typed edits and offers "Discard my edits
 * and reload" (which remounts the panel on the new row: the parent keys it by `updatedAt`) or
 * "Keep editing".
 */
export function ProductEdit({
  row,
  categories,
  onClose,
  onSaved,
  onReload,
}: {
  row: StaffProductRow;
  categories: readonly Category[];
  onClose: () => void;
  onSaved: (row: StaffProductRow, message: string) => void;
  onReload: () => void;
}) {
  const [start] = useState(() => formOf(row)); // what the panel opened with
  const [f, setF] = useState<Form>(start);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<{ text: string; stale: boolean } | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const mustConfirm = useRef(false); // the server wants the confirm flag the client did not think needed
  const form = useRef<HTMLFormElement>(null);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));
  const setLine = (i: number, k: keyof Line, v: string) =>
    set(
      "composition",
      f.composition.map((c, j) => (j === i ? { ...c, [k]: v } : c)),
    );

  const mrp = parseMrp(f.mrp);
  const label = tidy(f.packLabel);
  /** The pack these fields would sell, or null while the MRP or the label cannot be read. */
  const unit = mrp.ok ? unitOf(mrp.paise, label) : null;
  /** The question is about the pack: its strips change and the MRP does not change much. */
  const packOnly =
    mrp.ok && packNeedsConfirm(row.packLabel, label) && !mrpNeedsConfirm(row.mrpPaise, mrp.paise);
  const [mrpSeen, setMrpSeen] = useState(false); // the MRP error shows after the first blur or Save
  const mrpErr = mrpSeen && !mrp.ok ? mrp.error : "";
  /** The fields that differ from the row, as the request carries them. */
  const diff = (): Omit<ProductEditBody, "expectedUpdatedAt" | "confirmLargeMrpChange"> => {
    const trimmed = f.composition.map((c) => ({
      ingredient: tidy(c.ingredient),
      strength: tidy(c.strength),
    }));
    return {
      ...(tidy(f.name) !== row.name && { name: tidy(f.name) }),
      ...(tidy(f.packLabel) !== row.packLabel && { packLabel: tidy(f.packLabel) }),
      ...(tidy(f.dosageForm) !== row.dosageForm && { dosageForm: tidy(f.dosageForm) }),
      ...(f.category !== row.category && { category: f.category as Category["slug"] }),
      ...(JSON.stringify(trimmed) !== JSON.stringify(row.composition) && { composition: trimmed }),
      ...(mrp.ok && mrp.paise !== row.mrpPaise && { mrpPaise: mrp.paise }),
      ...(f.active !== row.active && { active: f.active }),
    };
  };
  const changes = diff();
  // After tidying, spaces alone are not an edit, nor is another spelling of the same MRP; an MRP
  // typed but not valid is, so Save can say what is wrong.
  const dirty = Object.keys(changes).length > 0 || !mrp.ok;

  const requestClose = () => (dirty ? setAsk("discard") : onClose());

  /** The first problem of each field, or none; the first invalid control gets focus. */
  const check = (): boolean => {
    const e: Record<string, string> = {};
    if (tidy(f.name) === "") e.name = COPY.errName;
    if (tidy(f.packLabel) === "") e.packLabel = COPY.errPack;
    else if (!readPack(tidy(f.packLabel))) e.packLabel = COPY.errPackStrip;
    if (tidy(f.dosageForm) === "") e.dosageForm = COPY.errForm;
    f.composition.forEach((c, i) => {
      if (tidy(c.ingredient) === "") e[`ingredient${i}`] = COPY.errIngredient;
      if (tidy(c.strength) === "") e[`strength${i}`] = COPY.errStrength;
    });
    setMrpSeen(true);
    setErrs(e);
    if (Object.keys(e).length > 0 || !mrp.ok) {
      queueMicrotask(() =>
        form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
      );
    }
    return Object.keys(e).length === 0 && mrp.ok;
  };

  const send = async (confirmedMrp: boolean) => {
    setBusy(true);
    setFailure(null);
    const body: ProductEditBody = {
      expectedUpdatedAt: row.updatedAt,
      ...changes,
      ...((confirmedMrp || mustConfirm.current) && { confirmLargeMrpChange: true }),
    };
    const res: AdminResult<{ product: StaffProductRow }> = await adminFetch(
      `/api/admin/products/${row.slug}`,
      { method: "PATCH", body },
    );
    setBusy(false);
    if (res.ok) {
      mustConfirm.current = false;
      const p = res.data.product;
      const onlyActive = Object.keys(changes).join() === "active";
      onSaved(
        p,
        onlyActive
          ? p.active
            ? COPY.nowActive(p.name)
            : COPY.nowHidden(p.name)
          : COPY.saved(p.name),
      );
      return;
    }
    if (res.error === "confirm_required") {
      mustConfirm.current = true;
      setAsk("mrp");
      return;
    }
    if (res.error === "claims_not_allowed") {
      const claim = claimsFailure({
        name: [changes.name ?? ""],
        packLabel: [changes.packLabel ?? ""],
        dosageForm: [changes.dosageForm ?? ""],
        composition: (changes.composition ?? []).flatMap((c) => [c.ingredient, c.strength]),
      });
      if (claim.field) setErrs({ [claim.field]: claim.text });
      setFailure({ text: claim.text, stale: false });
      return;
    }
    setFailure({
      text: res.error === "stale" ? COPY.staleEdit : failureText(res),
      stale: res.error === "stale",
    });
  };

  /** Save: check, then the two questions (a big MRP or pack change, hiding), then send. */
  const submit = (answered: { mrp?: boolean; hide?: boolean } = {}) => {
    if (busy || !check() || Object.keys(changes).length === 0) return;
    const bigMrp =
      changes.mrpPaise !== undefined && mrpNeedsConfirm(row.mrpPaise, changes.mrpPaise);
    const newPack =
      changes.packLabel !== undefined && packNeedsConfirm(row.packLabel, changes.packLabel);
    if (!answered.mrp && (bigMrp || newPack)) {
      setAsk("mrp");
      return;
    }
    if (!answered.hide && changes.active === false) {
      setAsk("hide");
      return;
    }
    void send(bigMrp || newPack);
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    submit();
  };
  const yes = (kind: Ask) => {
    setAsk(null);
    if (kind === "discard") onClose();
    else submit({ mrp: true, hide: kind === "hide" });
  };

  const area = categories.find((c) => c.slug === row.category)?.name ?? row.category;
  /** aria for a control whose own error `k` (or its group's error `group`) is showing. */
  const invalid = (k: string, group?: string) =>
    errs[k] || (group && errs[group])
      ? { "aria-invalid": true, "aria-describedby": `pe-${errs[k] ? k : group}-e` }
      : {};
  const err = (k: string) => (
    <span className="err" id={`pe-${k}-e`}>
      {errs[k]}
    </span>
  );

  return (
    <>
      <Panel
        title={row.name}
        sub={COPY.editSub(area, row.dosageForm)}
        onClose={requestClose}
        foot={
          <>
            <button type="button" className="btn ghost" onClick={requestClose}>
              {COPY.cancel}
            </button>
            <button type="submit" form="pe-form" className="btn primary" disabled={busy || !dirty}>
              {busy ? COPY.saving : COPY.save}
            </button>
          </>
        }
      >
        <form id="pe-form" ref={form} noValidate onSubmit={onSubmit} className="pd-form">
          {failure && (
            <div className="signout-error" role="alert">
              <span>{failure.text}</span>
              {failure.stale && (
                <>
                  <button type="button" className="btn sm" onClick={onReload}>
                    {COPY.reloadDiscard}
                  </button>
                  <button type="button" className="btn sm" onClick={() => setFailure(null)}>
                    {COPY.keepEditing}
                  </button>
                </>
              )}
            </div>
          )}
          <div className="form-grid">
            <div className={`field full${errs.name ? " invalid" : ""}`}>
              <label htmlFor="pe-name">{COPY.name}</label>
              <input
                id="pe-name"
                className="input"
                value={f.name}
                maxLength={80}
                autoComplete="off"
                data-autofocus
                onChange={(e) => set("name", e.target.value)}
                {...invalid("name")}
              />
              {err("name")}
            </div>
            <div className={`field${errs.packLabel ? " invalid" : ""}`}>
              <label htmlFor="pe-pack">{COPY.pack}</label>
              <input
                id="pe-pack"
                className="input"
                value={f.packLabel}
                maxLength={40}
                autoComplete="off"
                onChange={(e) => set("packLabel", e.target.value)}
                {...invalid("packLabel")}
              />
              <span className="hint">{COPY.packHint}</span>
              {err("packLabel")}
            </div>
            <div className={`field${errs.dosageForm ? " invalid" : ""}`}>
              <label htmlFor="pe-form-type">{COPY.form}</label>
              <input
                id="pe-form-type"
                className="input"
                value={f.dosageForm}
                maxLength={40}
                autoComplete="off"
                onChange={(e) => set("dosageForm", e.target.value)}
                {...invalid("dosageForm")}
              />
              {err("dosageForm")}
            </div>
            <div className="field full">
              <label htmlFor="pe-area">{COPY.area}</label>
              <select
                id="pe-area"
                className="select"
                value={f.category}
                onChange={(e) => set("category", e.target.value)}
              >
                {categories.map((c) => (
                  <option key={c.slug} value={c.slug}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className={`field${errs.composition ? " invalid" : ""}`}>
            <span className="lbl" id="pe-comp-l">
              {COPY.composition}
            </span>
            <div role="group" aria-labelledby="pe-comp-l">
              {f.composition.map((c, i) => (
                <div className="comp-row" key={i}>
                  <div className={`field${errs[`ingredient${i}`] ? " invalid" : ""}`}>
                    <label className="sr-only" htmlFor={`pe-ing-${i}`}>
                      {COPY.ingredient(i + 1)}
                    </label>
                    <input
                      id={`pe-ing-${i}`}
                      className="input"
                      value={c.ingredient}
                      placeholder={COPY.ingredientHint}
                      autoComplete="off"
                      onChange={(e) => setLine(i, "ingredient", e.target.value)}
                      {...invalid(`ingredient${i}`, "composition")}
                    />
                    {err(`ingredient${i}`)}
                  </div>
                  <div className={`field${errs[`strength${i}`] ? " invalid" : ""}`}>
                    <label className="sr-only" htmlFor={`pe-str-${i}`}>
                      {COPY.strength(i + 1)}
                    </label>
                    <input
                      id={`pe-str-${i}`}
                      className="input"
                      value={c.strength}
                      placeholder={COPY.strengthHint}
                      autoComplete="off"
                      onChange={(e) => setLine(i, "strength", e.target.value)}
                      {...invalid(`strength${i}`, "composition")}
                    />
                    {err(`strength${i}`)}
                  </div>
                  <button
                    type="button"
                    className="btn ghost icon-only"
                    aria-label={COPY.removeIngredient(i + 1)}
                    disabled={f.composition.length < 2}
                    onClick={() =>
                      set(
                        "composition",
                        f.composition.filter((_, j) => j !== i),
                      )
                    }
                  >
                    <svg
                      className="icon sm"
                      viewBox="0 0 24 24"
                      aria-hidden="true"
                      focusable="false"
                    >
                      <path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13" />
                    </svg>
                  </button>
                </div>
              ))}
            </div>
            {err("composition")}
            <button
              type="button"
              className="btn sm"
              disabled={f.composition.length >= MAX_INGREDIENTS}
              onClick={() =>
                set("composition", [...f.composition, { ingredient: "", strength: "" }])
              }
            >
              {COPY.addIngredient}
            </button>
          </div>

          <div className="form-grid">
            <div className={`field${mrpErr ? " invalid" : ""}`}>
              <label htmlFor="pe-mrp">{COPY.mrp}</label>
              <div className="input-affix">
                <span aria-hidden="true">₹</span>
                <input
                  id="pe-mrp"
                  className="input"
                  inputMode="decimal"
                  autoComplete="off"
                  value={f.mrp}
                  onChange={(e) => {
                    mustConfirm.current = false; // a new value is judged afresh
                    set("mrp", e.target.value);
                  }}
                  onBlur={() => setMrpSeen(true)}
                  aria-describedby="pe-mrp-h pe-mrp-e"
                  aria-invalid={mrpErr ? true : undefined}
                />
              </div>
              <span className="hint" id="pe-mrp-h">
                {COPY.mrpHint}
              </span>
              <span className="err" id="pe-mrp-e">
                {mrpErr}
              </span>
            </div>
            <div className="field">
              <span className="lbl">{COPY.selling}</span>
              <div className={`price-preview${!mrp.ok && f.mrp.trim() ? " bad" : ""}`}>
                {unit ? (
                  <>
                    <span>{packText(label, unit.stripsPerPack)}</span>
                    <b>{formatRupees(unit.unitPaise)}</b>
                    <span>{COPY.sellingFormula}</span>
                  </>
                ) : (
                  <span className="muted">
                    {mrp.ok || f.mrp.trim() ? COPY.cannotCompute : COPY.enterMrp}
                  </span>
                )}
              </div>
              <span className="hint">{COPY.sellingNote}</span>
            </div>
          </div>

          <div className="field">
            <span className="lbl" id="pe-active-l">
              {COPY.activeLabel}
            </span>
            <button
              type="button"
              role="switch"
              className="sw"
              aria-checked={f.active}
              aria-labelledby="pe-active-l"
              onClick={() => set("active", !f.active)}
            />
          </div>
          <p className="note-info">{COPY.auditNote}</p>
        </form>
      </Panel>
      {ask === "mrp" && mrp.ok && (
        <Confirm
          title={
            packOnly
              ? COPY.confirmPackTitle(row.packLabel, label)
              : COPY.confirmMrpTitle(formatRupees(row.mrpPaise), formatRupees(mrp.paise))
          }
          body={COPY.confirmMrpBody}
          rows={[
            [COPY.was, wasNow(row.mrpPaise, row.packLabel)],
            [COPY.now, wasNow(mrp.paise, label)],
          ]}
          ok={packOnly ? COPY.confirmPackOk : COPY.confirmMrpOk}
          danger
          onYes={() => yes("mrp")}
          onNo={() => setAsk(null)}
        />
      )}
      {ask === "hide" && (
        <Confirm
          title={COPY.hideTitle(row.name)}
          body={COPY.hideBody}
          ok={COPY.hideOk}
          danger
          onYes={() => yes("hide")}
          onNo={() => setAsk(null)}
        />
      )}
      {ask === "discard" && (
        <Confirm
          title={COPY.discardTitle}
          body={COPY.discardBody}
          ok={COPY.discardOk}
          back={COPY.keepEditing}
          danger
          onYes={() => yes("discard")}
          onNo={() => setAsk(null)}
        />
      )}
    </>
  );
}
