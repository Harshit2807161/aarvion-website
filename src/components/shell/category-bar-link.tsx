"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useEffect, useRef, type ReactNode } from "react";

/**
 * A category bar link that marks itself `aria-current="page"` when the shopper is on that path.
 * It is the bar's only client piece; the bar itself stays a server component, and the same
 * links are the 880px chip row (src/styles/catbar.css), so the chips carry it too. `usePathname()`
 * is runtime data under Cache Components, so only this leaf is in Suspense, with the same link
 * without `aria-current` as its static fallback.
 */
function CurrentLink({ href, children }: { href: string; children: ReactNode }) {
  const current = usePathname() === href;
  const ref = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (current && ref.current) revealChip(ref.current);
  }, [current]);
  return (
    <Link ref={ref} href={href} aria-current={current ? "page" : undefined}>
      {children}
    </Link>
  );
}

/**
 * On phones the bar is a sideways-scrolling chip row: scroll it (only it, never the page) so the
 * current chip is on screen, a gutter from the edge. Nothing moves when the chip already shows.
 */
export function revealChip(chip: HTMLElement) {
  const row = chip.closest<HTMLElement>(".catbar-in");
  if (!row || row.scrollWidth <= row.clientWidth) return;
  const r = row.getBoundingClientRect();
  const c = chip.getBoundingClientRect();
  if (c.left >= r.left && c.right <= r.right) return;
  const gutter = parseFloat(getComputedStyle(row).paddingLeft) || 0;
  row.scrollLeft += c.left - r.left - gutter;
}

export function CategoryBarLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Suspense fallback={<Link href={href}>{children}</Link>}>
      <CurrentLink href={href}>{children}</CurrentLink>
    </Suspense>
  );
}
