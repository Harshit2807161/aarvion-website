import { type ClassValue, clsx } from "clsx";

/**
 * Join class names, dropping falsy values. This is `cn` without `tailwind-merge` (about 8.7 kB
 * gzipped in every store page's first load, H15 audit in docs/dev/performance.md). Use it wherever
 * the classes are the project's own names (`btn`, `is-current`, `slide--eye`): none of them is a
 * Tailwind utility, so there is nothing for a merge to resolve. Use `cn` only where a call can
 * receive two utilities of one group (`px-2` and `px-4`), and only in code that is not on the
 * first-load path (it is lazy today, `src/components/ui/input-otp.tsx`).
 */
export function cx(...inputs: ClassValue[]): string {
  return clsx(inputs);
}
