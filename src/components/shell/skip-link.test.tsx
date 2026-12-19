import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { mockPathname } from "../../../tests/helpers/navigation-mocks";
import { SkipLink } from "./skip-link";

describe("SkipLink", () => {
  it.each([
    ["/product/sacuwin-50", "Skip to content", "main"],
    ["/", "Skip to medicines", "medicines"],
  ])("on %s, %s moves focus, not only the scroll position, to #%s", (path, name, id) => {
    mockPathname.value = path;
    const { container } = render(<SkipLink />);
    const target = container.appendChild(document.createElement("div"));
    target.id = id;
    fireEvent.click(screen.getByRole("link", { name }));
    expect(target).toHaveAttribute("tabindex", "-1");
    expect(document.activeElement).toBe(target);
  });
});
