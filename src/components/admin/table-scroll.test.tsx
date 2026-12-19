import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TableScroll } from "./table-scroll";

/** happy-dom has no layout: give the scroller the sizes a real one would have. */
function sized(box: HTMLElement, scrollWidth: number, clientWidth: number) {
  Object.defineProperty(box, "scrollWidth", { configurable: true, value: scrollWidth });
  Object.defineProperty(box, "clientWidth", { configurable: true, value: clientWidth });
}

function mount() {
  render(
    <TableScroll className="tbl-wrap" role="region" aria-label="Orders" tabIndex={0}>
      <table />
    </TableScroll>,
  );
  const box = screen.getByRole("region", { name: "Orders" });
  return { box, wrap: box.parentElement! };
}

describe("TableScroll", () => {
  it("passes its props to the scroller and wraps it for the edge shadows", () => {
    const { box, wrap } = mount();
    expect(box).toHaveClass("tbl-wrap");
    expect(box).toHaveAttribute("tabindex", "0");
    expect(wrap).toHaveClass("tbl-scroll");
  });

  it("shows a shadow only on the edge that has more to scroll to", () => {
    const { box, wrap } = mount();
    sized(box, 960, 400);
    fireEvent.scroll(box);
    expect(wrap).toHaveAttribute("data-more-start", "false");
    expect(wrap).toHaveAttribute("data-more-end", "true");

    box.scrollLeft = 200;
    fireEvent.scroll(box);
    expect(wrap).toHaveAttribute("data-more-start", "true");
    expect(wrap).toHaveAttribute("data-more-end", "true");

    box.scrollLeft = 560;
    fireEvent.scroll(box);
    expect(wrap).toHaveAttribute("data-more-start", "true");
    expect(wrap).toHaveAttribute("data-more-end", "false");
  });

  it("shows no shadow when the table fits", () => {
    const { box, wrap } = mount();
    sized(box, 400, 400);
    fireEvent.scroll(box);
    expect(wrap).toHaveAttribute("data-more-start", "false");
    expect(wrap).toHaveAttribute("data-more-end", "false");
  });
});
