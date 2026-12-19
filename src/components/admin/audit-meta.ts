import { formatRupees } from "@/lib/format/rupees";
import { ADMIN_COPY } from "./admin-copy";

const COPY = ADMIN_COPY.audit.meta;
type Value = string | number | boolean | null;

/** The keys whose number is money in integer paise. */
const MONEY = new Set([
  "amountPaise",
  "capturedPaise",
  "expectedPaise",
  "totalPaise",
  "payablePaise",
  "mrpPaise",
]);

/** The keys whose string is a code from a fixed list (not an id or a slug): shown in words. */
const CODES = new Set([
  "from",
  "to",
  "source",
  "reason",
  "resolution",
  "channel",
  "method",
  "type",
  "decision",
  "settlement",
  "imageSource",
  "mrpSource",
  "kind",
  "status",
]);

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "pending_payment" as "Pending payment"; a status or role from the copy keeps its own words. */
function word(code: string): string {
  const known =
    ADMIN_COPY.orders.statusChip[code as keyof typeof ADMIN_COPY.orders.statusChip] ??
    ADMIN_COPY.roles[code as keyof typeof ADMIN_COPY.roles];
  return known ?? sentence(code.replaceAll("_", " "));
}
/** "someKey" as "Some key", for a key this file has no label for. */
const humanKey = (k: string) => sentence(k.replace(/([A-Z])/g, " $1").toLowerCase());
const money = (v: Value) => (typeof v === "number" && v >= 0 ? formatRupees(v) : String(v));

/**
 * The readable lines for an audit row's `meta` (V3 m3: it showed raw keys such as
 * `amountPaise 27000` and `after null`). One line per fact, in the order the row stored them, with
 * `from` and `to` joined, the money in rupees, and the keys that only repeat the Record column or
 * hold a cursor left out. A key with no label is shown with its name made readable, so a new key
 * is never hidden.
 */
export function auditMetaLines(meta: Record<string, Value>): string[] {
  const out: string[] = [];
  for (const [key, value] of Object.entries(meta)) {
    if (value === null || COPY.hidden.includes(key)) continue;
    if (key === "to" && "from" in meta && meta.from !== null) continue; // written with `from`
    if (key === "mrpTo" || key === "packTo") continue; // written with `mrpFrom`, `packFrom`
    if (key === "from" && "to" in meta) {
      out.push(COPY.range(word(String(value)), word(String(meta.to))));
    } else if (key === "mrpFrom" && typeof meta.mrpTo === "number") {
      out.push(COPY.mrpRange(money(value), money(meta.mrpTo)));
    } else if (key === "packFrom") {
      out.push(COPY.packRange(String(value), String(meta.packTo)));
    } else if (key === "fields") {
      const names = String(value)
        .split(",")
        .filter(Boolean)
        .map((f) => COPY.fields[f] ?? humanKey(f).toLowerCase());
      out.push(`${COPY.changed} ${names.join(", ")}`);
    } else if (key === "by") {
      const who = ADMIN_COPY.orders.actors[value as keyof typeof ADMIN_COPY.orders.actors];
      out.push(`${COPY.by} ${(who ?? word(String(value))).toLowerCase()}`);
    } else if (key === "via") {
      out.push(COPY.via[String(value)] ?? word(String(value)));
    } else if (typeof value === "boolean") {
      const flag = COPY.flags[key];
      const text = flag ? flag[String(value) as "true" | "false"] : null;
      if (flag) {
        if (text) out.push(text);
      } else {
        out.push(`${COPY.keys[key] ?? humanKey(key)} ${value ? COPY.yes : COPY.no}`);
      }
    } else {
      const label = COPY.keys[key] ?? humanKey(key);
      const shown = MONEY.has(key)
        ? money(value)
        : typeof value === "string" && CODES.has(key)
          ? word(value)
          : String(value);
      out.push(`${label} ${shown}`);
    }
  }
  return out;
}
