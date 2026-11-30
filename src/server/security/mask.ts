/**
 * Masks for the only two places a phone or email may appear beyond the user's own record: the
 * outbox's `toMasked` and a staff view. Logs never carry even a masked value. Input that does not
 * look like what it should be is replaced by `***`, so a malformed value is never echoed back.
 */
const FULLY_MASKED = "***";
/** The longest address we hold (RFC 5321 forward path); anything longer is not one. */
const MAX_EMAIL_LENGTH = 254;

/** The first code point, so an emoji is never cut in half. */
const first = (s: string): string => String.fromCodePoint(s.codePointAt(0) ?? 0x2a);

/** `+919876543210` -> `+91******3210`: the first three characters and the last four are kept. */
export function maskPhone(e164: string): string {
  if (!/^\+[1-9]\d{9,14}$/.test(e164)) return FULLY_MASKED;
  return `${e164.slice(0, 3)}${"*".repeat(e164.length - 7)}${e164.slice(-4)}`;
}

/** `asha.rao@example.com` -> `a***@e***.com`: first character of each part, then the last label. */
export function maskEmail(email: string): string {
  if (email.length > MAX_EMAIL_LENGTH) return FULLY_MASKED;
  const at = email.lastIndexOf("@");
  if (at < 1 || at === email.length - 1 || /\s/.test(email)) return FULLY_MASKED;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const labels = domain.split(".");
  const last = labels.length > 1 ? labels[labels.length - 1] : "";
  return `${first(local)}***@${first(domain)}***${last ? `.${last}` : ""}`;
}
