"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { formatRupees } from "@/lib/format/rupees";
import type { StaffProductRow } from "@/server/catalogue/admin";
import { packText } from "@/server/catalogue/pricing";
import type { Category } from "@/server/catalogue/schema";
import { TableScroll } from "./table-scroll";
import { adminFetch } from "./admin-api";
import { readFailureText, type ReadFailure } from "./read-failure";
import { ADMIN_COPY } from "./admin-copy";
import { hasCap, useStaff } from "./admin-shell";
import { CategoryEdit } from "./category-edit";
import { ProductCreate } from "./product-create";
import { ProductEdit } from "./product-edit";
import { ProductPhotos } from "./product-photos";
import { Confirm, failureText, priceText, unitOf } from "./product-parts";

const COPY = ADMIN_COPY.products;

/** The products page: the table with its filters, and the panels it opens. */
export function ProductTable() {
  return hasCap(useStaff(), "products.edit") ? (
    <Products />
  ) : (
    <p className="empty">{COPY.noAccess}</p>
  );
}

type Notice = { kind: "ok" | "error"; text: string; reload?: boolean };
type Status = "" | "on" | "off";

/** The filters live in the address (`?area=<slug>&status=on|off&swap=1`), so a view can be shared and Back works. */
function queryOf(f: { area: string; status: Status; swap: boolean }): string {
  const q = new URLSearchParams();
  if (f.area) q.set("area", f.area);
  if (f.status) q.set("status", f.status);
  if (f.swap) q.set("swap", "1");
  const s = q.toString();
  return s ? `?${s}` : "";
}

function Products() {
  const [rows, setRows] = useState<StaffProductRow[] | null>(null);
  const [areas, setAreas] = useState<Category[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [failure, setFailure] = useState<ReadFailure>({ status: 0, error: "network" });
  const router = useRouter();
  const params = useSearchParams();
  // Only values the page knows are read; anything else in the address is ignored.
  const areaParam = params.get("area") ?? "";
  const area = areas.some((c) => c.slug === areaParam) ? areaParam : "";
  const statusParam = params.get("status");
  const status: Status = statusParam === "on" || statusParam === "off" ? statusParam : "";
  const swapOnly = params.get("swap") === "1";
  const filter = (next: Partial<{ area: string; status: Status; swap: boolean }>) => {
    router.replace(`/admin/products${queryOf({ area, status, swap: swapOnly, ...next })}`, {
      scroll: false,
    });
    setCursor(0);
  };
  const [areasOpen, setAreasOpen] = useState(false);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set()); // switches in flight
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [photosFor, setPhotosFor] = useState<string | null>(null);
  const [hiding, setHiding] = useState<StaffProductRow | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [cursor, setCursor] = useState(0);
  // The name or slug being looked for: every product is already loaded, so this filters here (V3 m10).
  const [query, setQuery] = useState("");
  const opener = useRef<HTMLElement | null>(null); // the switch or row that opened the hide question or the edit panel
  const body = useRef<HTMLTableSectionElement>(null);

  const load = useCallback(() => {
    void Promise.all([
      adminFetch<{ products: StaffProductRow[] }>("/api/admin/products"),
      adminFetch<{ categories: Category[] }>("/api/admin/categories"),
    ]).then(([p, c]) => {
      if (!p.ok || !c.ok) {
        setFailure(p.ok ? (c as ReadFailure) : p);
        setState("failed");
        return;
      }
      setRows(p.data.products);
      setAreas(c.data.categories);
      setState("ready");
    });
  }, []);
  useEffect(() => load(), [load]);

  const areaName = useMemo(() => new Map(areas.map((c) => [c.slug, c.name])), [areas]);
  const all = rows ?? [];
  const swapCount = all.filter((r) => r.needsPhotoSwap).length;
  const needle = query.trim().toLowerCase();
  const shown = all.filter(
    (r) =>
      (!needle || r.name.toLowerCase().includes(needle) || r.slug.includes(needle)) &&
      (!area || r.category === area) &&
      (!status || (status === "on") === r.active) &&
      (!swapOnly || r.needsPhotoSwap),
  );

  const replace = (p: StaffProductRow) =>
    setRows((prev) => prev?.map((r) => (r.slug === p.slug ? p : r)) ?? prev);
  const reload = () => {
    setNotice(null);
    load();
  };

  /** The table's switch: hiding asks first (see `Confirm`), showing does not. */
  const setActive = async (r: StaffProductRow, active: boolean) => {
    setHiding(null);
    if (pending.has(r.slug)) return;
    setPending((p) => new Set(p).add(r.slug));
    const res = await adminFetch<{ product: StaffProductRow }>(`/api/admin/products/${r.slug}`, {
      method: "PATCH",
      body: { expectedUpdatedAt: r.updatedAt, active },
    });
    setPending((p) => {
      const n = new Set(p);
      n.delete(r.slug);
      return n;
    });
    if (res.ok) {
      replace(res.data.product);
      setNotice({
        kind: "ok",
        text: (active ? COPY.nowActive : COPY.nowHidden)(res.data.product.name),
      });
    } else setNotice({ kind: "error", text: failureText(res), reload: res.error === "stale" });
  };

  // Whichever way the hide question or the edit panel ends, focus goes back to what opened it,
  // after the dialog has closed (its own restore would run too early). If that element is gone
  // (a hidden product drops out of a Status filter), the row now under the cursor takes it.
  useEffect(() => {
    if (hiding || editing || photosFor || adding || areasOpen || pending.size > 0) return; // a switch's answer is still to come
    const from = opener.current;
    opener.current = null;
    if (!from) return;
    const rows = body.current?.querySelectorAll<HTMLElement>("tr[tabindex]");
    (from.isConnected ? from : rows?.[Math.min(cursor, (rows?.length ?? 1) - 1)])?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when a dialog ends
  }, [hiding, editing, photosFor, adding, areasOpen, pending]);
  const open = (slug: string, from: HTMLElement) => {
    opener.current = from;
    setEditing(slug);
  };

  const move = (to: number) => {
    const i = Math.min(shown.length - 1, Math.max(0, to));
    setCursor(i);
    body.current?.querySelectorAll<HTMLElement>("tr")[i]?.focus();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTableRowElement>, i: number) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "ArrowDown") move(i + 1);
    else if (e.key === "ArrowUp") move(i - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(shown.length - 1);
    else if (e.key === "Enter") open(shown[i]!.slug, e.currentTarget);
    else return;
    e.preventDefault();
  };

  const photosRow = photosFor ? all.find((r) => r.slug === photosFor) : undefined;
  const row = editing ? all.find((r) => r.slug === editing) : undefined;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{COPY.title}</h1>
          <p>{COPY.sub}</p>
        </div>
        <span className="pd-head-acts">
          <button
            type="button"
            className="btn"
            onClick={(e) => {
              opener.current = e.currentTarget;
              setAreasOpen(true);
            }}
          >
            {COPY.areasButton}
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={(e) => {
              opener.current = e.currentTarget;
              setAdding(true);
            }}
          >
            {COPY.add}
          </button>
        </span>
      </div>
      <p className="sr-only" id="pd-grid-hint">
        {COPY.gridHint}
      </p>
      <div className="toolbar">
        <div className="field">
          <label htmlFor="pd-search">{COPY.searchLabel}</label>
          <input
            id="pd-search"
            className="input"
            type="search"
            autoComplete="off"
            placeholder={COPY.searchPlaceholder}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setCursor(0);
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="pd-area">{COPY.areaLabel}</label>
          <select
            id="pd-area"
            className="select"
            value={area}
            onChange={(e) => filter({ area: e.target.value })}
          >
            <option value="">{COPY.allAreas}</option>
            {areas.map((c) => (
              <option key={c.slug} value={c.slug}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="pd-status">{COPY.statusLabel}</label>
          <select
            id="pd-status"
            className="select"
            value={status}
            onChange={(e) => filter({ status: e.target.value as Status })}
          >
            <option value="">{COPY.statuses.all}</option>
            <option value="on">{COPY.statuses.on}</option>
            <option value="off">{COPY.statuses.off}</option>
          </select>
        </div>
        <button
          type="button"
          className={`btn${swapOnly ? " pd-swap-on" : ""}`}
          aria-pressed={swapOnly}
          onClick={() => filter({ swap: !swapOnly })}
        >
          {COPY.needsSwap} <span className="mono">{swapCount}</span>
        </button>
      </div>

      <p className="pd-note" role="status">
        {state === "loading" ? COPY.loading : notice?.kind === "ok" ? notice.text : ""}
      </p>
      {notice?.kind === "error" && (
        <div className="signout-error" role="alert">
          <span>{notice.text}</span>
          {notice.reload && (
            <button type="button" className="btn sm" onClick={reload}>
              {COPY.reload}
            </button>
          )}
        </div>
      )}
      {state === "failed" && (
        <div className="signout-error" role="alert">
          <span>{readFailureText(ADMIN_COPY.readFailure.subjects.products, failure)}</span>
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              setState("loading");
              load();
            }}
          >
            {COPY.retry}
          </button>
        </div>
      )}
      {state === "ready" && (
        <TableScroll className="tbl-wrap" tabIndex={0} role="region" aria-label={COPY.tableLabel}>
          <table className="tbl" aria-describedby="pd-grid-hint" style={{ minWidth: "56rem" }}>
            <thead>
              <tr>
                <th scope="col">
                  <span className="sr-only">{COPY.cols.photo}</span>
                </th>
                <th scope="col">{COPY.cols.product}</th>
                <th scope="col">{COPY.cols.composition}</th>
                <th scope="col">{COPY.cols.pack}</th>
                <th scope="col" className="r">
                  {COPY.cols.mrp}
                </th>
                <th scope="col" className="r">
                  {COPY.cols.price}
                </th>
                <th scope="col">{COPY.cols.area}</th>
                <th scope="col">{COPY.cols.photoState}</th>
                <th scope="col">{COPY.cols.active}</th>
              </tr>
            </thead>
            <tbody ref={body}>
              {shown.map((r, i) => {
                const composition = r.composition
                  .map((c) => `${c.ingredient} ${c.strength}`)
                  .join(", ");
                return (
                  <tr
                    key={r.slug}
                    tabIndex={i === Math.min(cursor, shown.length - 1) ? 0 : -1}
                    onKeyDown={(e) => onKeyDown(e, i)}
                    onFocus={(e) => e.target === e.currentTarget && setCursor(i)}
                    onClick={(e) => open(r.slug, e.currentTarget)}
                  >
                    <td>
                      {/* eslint-disable-next-line @next/next/no-img-element -- a 36px staff thumbnail */}
                      <img
                        className="thumb"
                        src={r.thumb.src}
                        alt=""
                        width={36}
                        height={36}
                        loading="lazy"
                      />
                    </td>
                    <td>
                      <strong style={{ fontWeight: 600 }}>{r.name}</strong>
                      <span className="sub">{r.dosageForm}</span>
                    </td>
                    <td className="clip" title={composition}>
                      {composition}
                    </td>
                    <td>{r.packLabel}</td>
                    <td className="r">
                      {formatRupees(r.mrpPaise)}
                      {r.mrpSource === "default" && ` ${COPY.defaultMrp}`}
                    </td>
                    <td className="r">
                      <strong style={{ fontWeight: 600 }}>
                        {priceText(r.mrpPaise, r.packLabel)}
                      </strong>
                      {(unitOf(r.mrpPaise, r.packLabel)?.stripsPerPack ?? 1) > 1 && (
                        <span className="sub">
                          {packText(r.packLabel, unitOf(r.mrpPaise, r.packLabel)!.stripsPerPack)}
                        </span>
                      )}
                    </td>
                    <td>{areaName.get(r.category) ?? r.category}</td>
                    <td>
                      {r.needsPhotoSwap ? (
                        <span className="chip photo">{COPY.swapChip}</span>
                      ) : (
                        <span className="chip ok">{COPY.sources[r.imageSource]}</span>
                      )}
                      {r.needsPhotoSwap && (
                        <span className="sub">{COPY.sources[r.imageSource]}</span>
                      )}
                      <button
                        type="button"
                        className="btn sm ghost"
                        aria-label={COPY.changePhotos(r.name)}
                        onClick={(e) => {
                          e.stopPropagation();
                          opener.current = e.currentTarget;
                          setPhotosFor(r.slug);
                        }}
                      >
                        {COPY.changePhotosShort}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        role="switch"
                        className="sw"
                        aria-checked={r.active}
                        aria-label={COPY.switchLabel(r.name)}
                        aria-disabled={pending.has(r.slug) || undefined}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (pending.has(r.slug)) return;
                          if (r.active) {
                            opener.current = e.currentTarget;
                            setHiding(r);
                          } else void setActive(r, true);
                        }}
                      />
                    </td>
                  </tr>
                );
              })}
              {shown.length === 0 && (
                <tr>
                  <td colSpan={9} className="empty">
                    <strong>{COPY.emptyTitle}</strong>
                    {needle ? COPY.emptySearchHint(all.length) : COPY.emptyHint(all.length)}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <div className="tbl-foot">
            <span>{COPY.count(shown.length, all.length)}</span>
            <span>{COPY.foot}</span>
          </div>
        </TableScroll>
      )}

      {row && (
        <ProductEdit
          key={`${row.slug}:${row.updatedAt}`}
          row={row}
          categories={areas}
          onClose={() => setEditing(null)}
          onSaved={(p, text) => {
            replace(p);
            setEditing(null);
            setNotice({ kind: "ok", text });
          }}
          onReload={reload}
        />
      )}
      {adding && (
        <ProductCreate
          categories={areas}
          onClose={() => setAdding(false)}
          onAdded={(p, text) => {
            setRows((prev) => (prev ? [...prev, p] : prev));
            // The new row is inactive: a filter on status, area or needs-swap could hide it.
            if (area || status || swapOnly) router.replace("/admin/products", { scroll: false });
            setAdding(false);
            setNotice({ kind: "ok", text });
          }}
        />
      )}
      {photosRow && (
        <ProductPhotos
          key={`${photosRow.slug}:${photosRow.updatedAt}`}
          row={photosRow}
          onClose={() => setPhotosFor(null)}
          onSaved={(p, text) => {
            replace(p);
            setPhotosFor(null);
            setNotice({ kind: "ok", text });
          }}
        />
      )}
      {areasOpen && (
        <CategoryEdit
          categories={areas}
          onClose={() => setAreasOpen(false)}
          onSaved={(c) => setAreas((prev) => prev.map((a) => (a.slug === c.slug ? c : a)))}
        />
      )}
      {hiding && (
        <Confirm
          title={COPY.hideTitle(hiding.name)}
          body={COPY.hideBody}
          ok={COPY.hideOk}
          danger
          onYes={() => void setActive(hiding, false)}
          onNo={() => setHiding(null)}
        />
      )}
    </>
  );
}
