import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { mockPathname } from "../../../tests/helpers/navigation-mocks";
import { SkipLink } from "./skip-link";

describe("SkipLink", () => {
  it("moves focus to the content, not only the scroll position", () => {
    mockPathname.value = "/product/sacuwin-50";
    render(
      <>
        <SkipLink />
        <main id="main">content</main>
      </>,
    );
    fireEvent.click(screen.getByRole("link", { name: "Skip to content" }));
    const main = document.getElementById("main")!;
    expect(main).toHaveAttribute("tabindex", "-1");
    expect(document.activeElement).toBe(main);
  });

  it("on the home page focuses the medicines region", () => {
    mockPathname.value = "/";
    render(
      <>
        <SkipLink />
        <div id="medicines">rails</div>
      </>,
    );
    fireEvent.click(screen.getByRole("link", { name: "Skip to medicines" }));
    expect(document.activeElement).toBe(document.getElementById("medicines"));
  });
});
