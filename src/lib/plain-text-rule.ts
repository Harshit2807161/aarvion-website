/**
 * The one plain-text character rule (H16 m11): a Unicode control, format, line or paragraph
 * separator, surrogate or private-use character. `plainText()` (`plain-text.ts`, zod, for the
 * server's schemas) and the checkout's address check (no zod in store client code) both use this,
 * so the browser can never accept an address the server refuses.
 */
export const NOT_PLAIN_TEXT = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}]/u;
