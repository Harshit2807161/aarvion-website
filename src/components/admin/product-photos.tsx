"use client";

import { useEffect, useRef, useState } from "react";
import type { StaffProductDetail, StaffProductRow } from "@/server/catalogue/admin";
import type { ImageSource } from "@/server/catalogue/schema";
import { adminFetch } from "./admin-api";
import { ADMIN_COPY } from "./admin-copy";
import { Confirm, Panel, failureText } from "./product-parts";

const COPY = ADMIN_COPY.products;
/** The server's limit (`PRODUCT_PHOTO_MAX_BYTES`, a server-only module): checked here first. */
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_PHOTOS = 6; // ImagesBody.images
const TYPES = ["image/jpeg", "image/png", "image/webp"];
const SOURCES = [
  "aarvion",
  "win2age",
  "unbranded",
  "placeholder",
] as const satisfies readonly ImageSource[];

type Item = {
  id: number;
  name: string;
  src: string | null; // the stored path once uploaded
  status: "uploading" | "done" | "failed";
  error?: string;
  file?: File; // kept so a failed upload can be tried again
};
/** A stored path staff may keep: uploaded through this editor. The catalogue's own are not. */
const isMedia = (src: string) => src.startsWith("/media/");

let nextId = 1;

/**
 * The photo editor of one product. Staff add photos (and a cutout), put them in order, say what
 * the photos show, and save: files go up first (`POST .../photos`, one at a time, so a busy
 * image queue is a single wait), then `PUT .../images` sets the list. Photos that come with the
 * catalogue (`/products/…`) cannot be kept in the list, so they show read-only and are replaced by
 * what is saved. A product whose photos are not Aarvion's is marked for a swap: adding a photo
 * switches the choice to "Aarvion pack" (unless staff chose another by hand), and saving clears
 * the swap flag.
 */
export function ProductPhotos({
  row,
  onClose,
  onSaved,
}: {
  row: StaffProductRow;
  onClose: () => void;
  onSaved: (row: StaffProductRow, message: string) => void;
}) {
  const [detail, setDetail] = useState<StaffProductDetail | "failed" | null>(null);
  const [photos, setPhotos] = useState<Item[]>([]);
  const [cutout, setCutout] = useState<Item | null>(null);
  const [source, setSource] = useState<ImageSource>(row.imageSource);
  const touched = useRef(false); // the source was chosen by hand
  const [notes, setNotes] = useState<string[]>([]);
  const [failure, setFailure] = useState<{ text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [changed, setChanged] = useState(false);

  const keeping = useRef(false);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set()); // the stored photos it opened with
  const [latest, setLatest] = useState<StaffProductDetail["images"]>([]); // after a stale save
  /** Reads the product; `keep` leaves the photos and cutout as they are (a rebase after `stale`). */
  const load = (keep = false) => {
    keeping.current = keep; // a Try again after a failed re-read must not reset the list
    void adminFetch<{ product: StaffProductDetail }>(`/api/admin/products/${row.slug}`).then(
      (res) => {
        if (!res.ok) return setDetail("failed");
        const d = res.data.product;
        setDetail(d);
        if (keep) {
          // Photos another staff member saved meanwhile are shown, so Save does not replace them unseen.
          setLatest(d.images);
          return;
        }
        setOpened(new Set(d.images.filter((i) => isMedia(i.src)).map((i) => i.src)));
        const kept = (src: string, name: string): Item => ({
          id: nextId++,
          name,
          src,
          status: "done",
        });
        setPhotos(d.images.filter((i) => isMedia(i.src)).map((i) => kept(i.src, i.alt)));
        if (d.cutout && isMedia(d.cutout.src)) setCutout(kept(d.cutout.src, d.cutout.alt));
      },
    );
  };
  useEffect(load, [row.slug]);
  const removed = useRef(new Set<number>()); // items removed while their upload was in flight

  /** One file up: refused here when too big or of another type, else sent as it is. */
  const upload = async (file: File, kind: "photo" | "cutout"): Promise<void> => {
    const id = nextId++;
    const item = (over: Partial<Item>): Item => ({
      id,
      name: file.name,
      src: null,
      status: "failed",
      file,
      ...over,
    });
    const put = (it: Item) =>
      removed.current.has(id)
        ? undefined
        : kind === "photo"
          ? setPhotos((p) =>
              p.some((x) => x.id === id) ? p.map((x) => (x.id === id ? it : x)) : [...p, it],
            )
          : setCutout(it);
    if (!TYPES.includes(file.type)) return put(item({ error: COPY.badType(file.name) }));
    if (file.size > MAX_BYTES) return put(item({ error: COPY.tooBig(file.name) }));
    setChanged(true); // an upload under way is unsaved work
    put(item({ status: "uploading" }));
    const res = await adminFetch<{ image: { src: string } }>(
      `/api/admin/products/${row.slug}/photos?kind=${kind}`,
      { method: "POST", raw: file },
    );
    setChanged(true);
    if (!res.ok) {
      const errors: Record<string, string> = COPY.uploadErrors;
      const text =
        res.error === "busy"
          ? COPY.busy(res.retryAfterSec)
          : Object.hasOwn(errors, res.error)
            ? errors[res.error]!
            : failureText(res);
      return put(item({ error: text }));
    }
    put(item({ status: "done", src: res.data.image.src, file: undefined }));
    if (kind === "photo" && !touched.current) setSource("aarvion");
  };
  /** Retrying keeps the failed item's place: it is replaced, not appended. */
  const retry = (it: Item, kind: "photo" | "cutout") => {
    if (kind === "photo") setPhotos((p) => p.filter((x) => x.id !== it.id));
    else setCutout(null);
    void upload(it.file!, kind);
  };

  const addPhotos = async (files: FileList | null) => {
    const list = [...(files ?? [])];
    const room = MAX_PHOTOS - photos.length;
    const take = list.slice(0, Math.max(0, room));
    setNotes(list.length > take.length ? [COPY.maxPhotos] : []);
    for (const f of take) await upload(f, "photo"); // one at a time: a busy queue is one wait
  };

  const move = (i: number, by: number) => {
    setChanged(true);
    setPhotos((p) => {
      const q = [...p];
      [q[i], q[i + by]] = [q[i + by]!, q[i]!];
      return q;
    });
  };

  const theirs = latest.filter(
    (i) => isMedia(i.src) && !opened.has(i.src) && !photos.some((p) => p.src === i.src),
  );
  const done = photos.filter((p) => p.status === "done");
  const uploading = photos.some((p) => p.status === "uploading") || cutout?.status === "uploading";
  const canSave = detail !== null && detail !== "failed" && done.length > 0 && !uploading && !busy;
  const dirty = changed || source !== row.imageSource;

  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    setFailure(null);
    const res = await adminFetch<{ product: StaffProductRow }>(
      `/api/admin/products/${row.slug}/images`,
      {
        method: "PUT",
        body: {
          expectedUpdatedAt: (detail as StaffProductDetail).updatedAt,
          images: done.map((p) => p.src!),
          cutout: cutout?.status === "done" ? cutout.src : null,
          imageSource: source,
        },
      },
    );
    setBusy(false);
    if (res.ok) return onSaved(res.data.product, COPY.photosSaved(res.data.product.name));
    if (res.error === "stale") {
      // The save replaces the whole set and the uploaded paths stay valid, so rebase: read the
      // product's new version and let staff save the same photos again.
      load(true);
      setFailure({ text: COPY.staleKept });
      return;
    }
    const errors: Record<string, string> = COPY.photoSaveErrors;
    setFailure({
      text: Object.hasOwn(errors, res.error) ? errors[res.error]! : failureText(res),
    });
  };
  const requestClose = () => (dirty ? setAsking(true) : onClose());

  const seed =
    detail && detail !== "failed"
      ? [...detail.images, ...(detail.cutout ? [detail.cutout] : [])].filter((i) => !isMedia(i.src))
      : [];
  const listed = (it: Item, kind: "photo" | "cutout", n?: number) => (
    <>
      {it.status === "done" && it.src && (
        // eslint-disable-next-line @next/next/no-img-element -- a staff preview of a stored photo
        <img className="thumb" src={it.src} alt={COPY.photoN(n ?? 1)} width={36} height={36} />
      )}
      <span className="pd-photo-name">
        {it.status === "uploading" ? COPY.uploading(it.name) : it.name}
      </span>
      {it.status === "failed" && (
        <span className="pd-photo-err" role="alert">
          {it.error}
        </span>
      )}
    </>
  );

  return (
    <>
      <Panel
        title={COPY.photosTitle(row.name)}
        sub={COPY.photosSub}
        onClose={requestClose}
        foot={
          <>
            <button type="button" className="btn ghost" onClick={requestClose}>
              {COPY.cancel}
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={!canSave}
              onClick={() => void save()}
            >
              {busy ? COPY.saving : COPY.savePhotos}
            </button>
          </>
        }
      >
        {detail === "failed" && (
          <div className="signout-error" role="alert">
            <span>{COPY.loadFailed}</span>
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                setDetail(null);
                load(keeping.current);
              }}
            >
              {COPY.retry}
            </button>
          </div>
        )}
        <p className="sr-only" role="status">
          {uploading
            ? COPY.uploading(
                [...photos, ...(cutout ? [cutout] : [])].find((i) => i.status === "uploading")!
                  .name,
              )
            : done.length > 0
              ? COPY.photosReady(done.length)
              : ""}
        </p>
        {row.needsPhotoSwap && (
          <p className="note-info">
            {COPY.swapBanner[row.imageSource as keyof typeof COPY.swapBanner]}
          </p>
        )}
        {failure && (
          <div className="signout-error" role="alert">
            <span>{failure.text}</span>
          </div>
        )}
        {theirs.length > 0 && (
          <div>
            <p className="muted">{COPY.savedMeanwhile}</p>
            <div className="pd-seed">
              {theirs.map((i) => (
                // eslint-disable-next-line @next/next/no-img-element -- a staff preview
                <img key={i.src} className="thumb" src={i.src} alt="" width={36} height={36} />
              ))}
            </div>
          </div>
        )}
        {seed.length > 0 && (
          <div>
            <p className="muted">{COPY.seedNote}</p>
            <div className="pd-seed">
              {seed.map((i) => (
                // eslint-disable-next-line @next/next/no-img-element -- a staff preview
                <img key={i.src} className="thumb" src={i.src} alt="" width={36} height={36} />
              ))}
            </div>
          </div>
        )}
        <div className="field">
          <span className="lbl" id="pp-photos-l">
            {COPY.photosHeading}
          </span>
          <ul className="pd-photos" aria-labelledby="pp-photos-l">
            {photos.map((it, i) => (
              <li key={it.id}>
                {listed(it, "photo", i + 1)}
                <span className="pd-photo-acts">
                  {it.status === "failed" && it.file && (
                    <button type="button" className="btn sm" onClick={() => retry(it, "photo")}>
                      {COPY.tryAgain}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn sm ghost"
                    aria-label={COPY.moveUp(i + 1)}
                    disabled={i === 0}
                    onClick={() => move(i, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="btn sm ghost"
                    aria-label={COPY.moveDown(i + 1)}
                    disabled={i === photos.length - 1}
                    onClick={() => move(i, 1)}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="btn sm ghost"
                    aria-label={COPY.removePhoto(i + 1)}
                    onClick={() => {
                      setChanged(true);
                      removed.current.add(it.id);
                      setPhotos((p) => p.filter((x) => x.id !== it.id));
                    }}
                  >
                    {COPY.remove}
                  </button>
                </span>
              </li>
            ))}
          </ul>
          {done.length > 1 && <span className="hint">{COPY.firstIsMain}</span>}
          {notes.map((n) => (
            <span key={n} className="hint">
              {n}
            </span>
          ))}
          <label
            className={`btn sm pd-file${photos.length >= MAX_PHOTOS ? " off" : ""}`}
            htmlFor="pp-add"
          >
            {COPY.addPhotos}
          </label>
          <input
            id="pp-add"
            type="file"
            className="sr-only"
            accept={TYPES.join(",")}
            multiple
            aria-label={COPY.addPhotos}
            disabled={photos.length >= MAX_PHOTOS}
            onChange={(e) => {
              void addPhotos(e.target.files);
              e.target.value = "";
            }}
          />
        </div>
        <div className="field">
          <span className="lbl">{COPY.cutoutHeading}</span>
          {cutout && (
            <div className="pd-cutout">
              {listed(cutout, "cutout")}
              {cutout.status === "failed" && cutout.file && (
                <button type="button" className="btn sm" onClick={() => retry(cutout, "cutout")}>
                  {COPY.tryAgain}
                </button>
              )}
              <button
                type="button"
                className="btn sm ghost"
                onClick={() => {
                  setChanged(true);
                  setCutout(null);
                }}
              >
                {COPY.removeCutout}
              </button>
            </div>
          )}
          <label className="btn sm pd-file" htmlFor="pp-cut">
            {cutout ? COPY.replaceCutout : COPY.addCutout}
          </label>
          <input
            id="pp-cut"
            type="file"
            className="sr-only"
            accept={TYPES.join(",")}
            aria-label={cutout ? COPY.replaceCutout : COPY.addCutout}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void upload(f, "cutout");
              e.target.value = "";
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="pp-source">{COPY.sourceLabel}</label>
          <select
            id="pp-source"
            className="select"
            value={source}
            onChange={(e) => {
              touched.current = true;
              setSource(e.target.value as ImageSource);
            }}
          >
            {SOURCES.map((s) => (
              <option key={s} value={s}>
                {COPY.sources[s]}
              </option>
            ))}
          </select>
        </div>
        {done.length === 0 && detail !== null && <p className="hint">{COPY.needPhoto}</p>}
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
