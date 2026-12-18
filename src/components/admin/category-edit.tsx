"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { CategoryEditBody } from "@/server/catalogue/admin";
import type { Category } from "@/server/catalogue/schema";
import { adminFetch } from "./admin-api";
import { ADMIN_COPY } from "./admin-copy";
import { Panel, failureText, tidy } from "./product-parts";

const COPY = ADMIN_COPY.products;
const STATUSES = ["live", "coming_soon", "hidden"] as const satisfies readonly Category["status"][];

/**
 * The therapy-area panel: one small form per area (name and status), each saved on its own with
 * `PATCH /api/admin/categories/[slug]`, sending only what changed. The slug, and so the URL,
 * never changes. The server's refusals (`no_active_products`, `claims_not_allowed`) show under
 * the form they came from. Taking a live area off the store (Hidden or Coming soon) asks first,
 * as switching off one product does: one select and Save would take a whole shelf away (D24
 * Minor 4).
 */
export function CategoryEdit({
  categories,
  onClose,
  onSaved,
}: {
  categories: readonly Category[];
  onClose: () => void;
  onSaved: (c: Category) => void;
}) {
  const [note, setNote] = useState<string | null>(null);
  return (
    <Panel title={COPY.areasTitle} sub={COPY.areasSub} onClose={onClose}>
      <p role="status">{note}</p>
      {categories.map((c) => (
        <AreaForm
          key={`${c.slug}:${c.name}:${c.status}`}
          category={c}
          onSaved={(saved) => {
            setNote(COPY.areaSaved(saved.name));
            onSaved(saved);
          }}
        />
      ))}
    </Panel>
  );
}

function AreaForm({ category, onSaved }: { category: Category; onSaved: (c: Category) => void }) {
  const [name, setName] = useState(category.name);
  const [status, setStatus] = useState<Category["status"]>(category.status);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const askId = useId();
  const goBack = useRef<HTMLButtonElement>(null);
  const save = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (asking) goBack.current?.focus();
  }, [asking]);
  const changed: CategoryEditBody = {
    ...(tidy(name) !== category.name && { name: tidy(name) }),
    ...(status !== category.status && { status }),
  };

  const offStore = category.status === "live" && changed.status !== undefined;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy || Object.keys(changed).length === 0) return;
    if (offStore) setAsking(true);
    else void send();
  };
  const send = async () => {
    setAsking(false);
    setBusy(true);
    setError(null);
    const res = await adminFetch<{ category: Category }>(`/api/admin/categories/${category.slug}`, {
      method: "PATCH",
      body: changed,
    });
    setBusy(false);
    if (res.ok) onSaved(res.data.category);
    else {
      const errors: Record<string, string> = COPY.areaErrors;
      setError(Object.hasOwn(errors, res.error) ? errors[res.error]! : failureText(res));
    }
  };

  return (
    <form className="pd-area" aria-label={COPY.areaEdit(category.name)} onSubmit={submit}>
      <div className="field">
        <label htmlFor={`area-${category.slug}-name`}>{COPY.areaName}</label>
        <input
          id={`area-${category.slug}-name`}
          className="input"
          value={name}
          maxLength={40}
          autoComplete="off"
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor={`area-${category.slug}-status`}>{COPY.areaStatus}</label>
        <select
          id={`area-${category.slug}-status`}
          className="select"
          value={status}
          onChange={(e) => setStatus(e.target.value as Category["status"])}
        >
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {COPY.areaStatuses[s]}
            </option>
          ))}
        </select>
      </div>
      <button
        ref={save}
        type="submit"
        className="btn"
        disabled={busy || asking || Object.keys(changed).length === 0}
      >
        {busy ? COPY.saving : COPY.areaSave}
      </button>
      {asking && (
        <div className="pd-area-ask" role="group" aria-labelledby={askId}>
          <p id={askId}>
            <strong>{COPY.areaOffTitle(category.name)}</strong>
          </p>
          <p>{COPY.areaOffBody}</p>
          <button
            ref={goBack}
            type="button"
            className="btn sm"
            onClick={() => {
              setAsking(false);
              // The Save button is enabled again only after this render.
              requestAnimationFrame(() => save.current?.focus());
            }}
          >
            {COPY.goBack}
          </button>{" "}
          <button type="button" className="btn sm danger" onClick={() => void send()}>
            {COPY.areaOffOk}
          </button>
        </div>
      )}
      {error && (
        <p className="pd-area-err" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
