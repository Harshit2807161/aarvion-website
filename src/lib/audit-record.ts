/**
 * What an audit record id looks like per record type. One module for the server's filter
 * (`admin/audit-view.ts`) and the audit table's own check before it sends, so the two cannot
 * drift. Pure: no imports, safe for the browser.
 */
export const AUDIT_TARGET_TYPES = [
  "order",
  "prescription",
  "product",
  "category",
  "user",
  "notification",
] as const;
export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number];

export const HEX_ID = /^[0-9a-f]{24}$/;
export const ORDER_NUMBER = /^AAR-\d{4}-\d{5,}$/;
export const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Whether `id` is a record id of that type: an order's number or id, a slug, or an ObjectId. */
export function recordIdFits(type: AuditTargetType, id: string): boolean {
  if (type === "order") return HEX_ID.test(id) || ORDER_NUMBER.test(id);
  if (type === "product" || type === "category") return SLUG.test(id);
  return HEX_ID.test(id);
}

/**
 * A pasted record id as the API wants it: trimmed; an order number in capitals, a slug in lower
 * case, an ObjectId (24 hex digits, as copied in either case) in lower case.
 */
export function normaliseRecordId(type: string, raw: string): string {
  const id = raw.trim();
  if (/^[0-9a-f]{24}$/i.test(id)) return id.toLowerCase();
  if (type === "order") return /^aar-/i.test(id) ? id.toUpperCase() : id;
  return type === "product" || type === "category" ? id.toLowerCase() : id;
}
