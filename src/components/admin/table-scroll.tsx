"use client";

import { useEffect, useRef, type ComponentPropsWithoutRef } from "react";

/**
 * The scroll box of an admin table, with a soft shadow on each edge that has more to scroll to
 * (V3 m1: the right-hand columns were cut off with no sign they scroll). The shadows are drawn by
 * the wrapper (`.tbl-scroll`, in admin.css) and follow its `data-more-start` and `data-more-end`
 * flags, set here from the scroll position and the sizes. Everything else goes to the scroller.
 */
export function TableScroll(props: ComponentPropsWithoutRef<"div">) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    const box = boxRef.current;
    if (!wrap || !box) return;
    const measure = () => {
      const max = box.scrollWidth - box.clientWidth;
      // A pixel of slack: fractional widths leave the end a hair short of the maximum.
      wrap.dataset.moreStart = String(Math.abs(box.scrollLeft) > 1);
      wrap.dataset.moreEnd = String(max - Math.abs(box.scrollLeft) > 1);
    };
    measure();
    box.addEventListener("scroll", measure, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(box);
    for (const child of Array.from(box.children)) observer?.observe(child);
    window.addEventListener("resize", measure);
    return () => {
      box.removeEventListener("scroll", measure);
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  return (
    <div ref={wrapRef} className="tbl-scroll" data-more-start="false" data-more-end="false">
      <div ref={boxRef} {...props} />
    </div>
  );
}
