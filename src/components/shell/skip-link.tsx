"use client";

import { usePathname } from "next/navigation";
import type { MouseEvent } from "react";

/**
 * Moves focus to the skip target, not only the scroll position: a section is not focusable, so
 * following the hash alone left focus on the body (final pass, 2026-12-19). The target gets
 * `tabindex="-1"` (focusable from script, never a tab stop); the hash still changes as before.
 */
export function focusSkipTarget(e: MouseEvent<HTMLAnchorElement>) {
  const target = document.getElementById(e.currentTarget.hash.slice(1));
  if (!target) return;
  if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  target.focus();
}

/** First focusable element on every customer page: jumps past the header to the content. */
export function SkipLink() {
  const home = usePathname() === "/";
  return (
    <a className="skip" href={home ? "#medicines" : "#main"} onClick={focusSkipTarget}>
      {home ? "Skip to medicines" : "Skip to content"}
    </a>
  );
}
