import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SelectField } from "./select-field";

const options = (
  <>
    <option value="">Choose one</option>
    <option>Delhi</option>
  </>
);

describe("SelectField", () => {
  it("associates a visible label with the select", () => {
    render(
      <SelectField id="s" label="State" autoComplete="address-level1">
        {options}
      </SelectField>,
    );
    const select = screen.getByLabelText("State");
    expect(select).toBe(document.getElementById("s"));
    expect(select.className).toBe("field-box select");
    expect(select.getAttribute("autocomplete")).toBe("address-level1");
  });

  it("ties an error to the select and marks it invalid; the alert can be left to a summary", () => {
    const { container, rerender } = render(
      <SelectField id="s" label="State" error="Choose the state.">
        {options}
      </SelectField>,
    );
    const select = screen.getByLabelText("State");
    expect(select).toHaveAttribute("aria-invalid", "true");
    expect(select).toHaveAttribute("aria-describedby", "s-err");
    expect(container.querySelector(".field")).toHaveClass("is-invalid");
    expect(screen.getByRole("alert")).toHaveTextContent("Choose the state.");

    rerender(
      <SelectField id="s" label="State" error="Choose the state." errorAlert={false}>
        {options}
      </SelectField>,
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.getElementById("s-err")).toHaveTextContent("Choose the state.");

    rerender(
      <SelectField id="s" label="State">
        {options}
      </SelectField>,
    );
    expect(select).not.toHaveAttribute("aria-invalid");
    expect(select).not.toHaveAttribute("aria-describedby");
  });
});
