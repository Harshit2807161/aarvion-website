import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Rupees } from "./rupees";
import { PriceInline, StampPrice } from "./stamp-price";

describe("StampPrice", () => {
  it("renders the v2 stamp for MRP 40700", () => {
    const { container } = render(<StampPrice mrpPaise={40700} packLabel="30 tablets" />);
    expect(container.querySelector("p.stamp")).not.toBeNull();
    expect(container.querySelector("s.stamp-mrp")?.textContent).toBe("Printed MRP ₹407");
    expect(container.querySelector(".off")?.textContent).toBe(", 4% off");
    expect(container.querySelector(".stamp-price .dm")?.textContent).toBe("₹387");
    expect(container.querySelector(".stamp-price")?.textContent).toBe(", our price ₹387");
  });

  it("floors the % off (20900 is 9%)", () => {
    const { container } = render(<StampPrice mrpPaise={20900} packLabel="30 tablets" />);
    expect(container.querySelector(".off")?.textContent).toBe(", 9% off");
    expect(container.querySelector(".stamp-price .dm")?.textContent).toBe("₹189");
  });

  it("omits the % off tag when the floor is 0, keeping the MRP and price", () => {
    const { container } = render(<StampPrice mrpPaise={200001} packLabel="30 tablets" />);
    expect(container.querySelector(".off")).toBeNull();
    expect(container.textContent).not.toContain("0% off");
    expect(container.querySelector("s.stamp-mrp")?.textContent).toBe("Printed MRP ₹2,000.01");
    expect(container.querySelector(".stamp-price .dm")?.textContent).toBe("₹1,980.01");
  });

  it("still shows 1% off at exactly Rs 2,000 MRP", () => {
    const { container } = render(<StampPrice mrpPaise={200000} packLabel="30 tablets" />);
    expect(container.querySelector(".off")?.textContent).toBe(", 1% off");
  });

  it("merges className", () => {
    const { container } = render(
      <StampPrice mrpPaise={40700} packLabel="30 tablets" className="x" />,
    );
    expect(container.querySelector("p.stamp.x")).not.toBeNull();
  });

  it("throws RangeError for an MRP that cannot carry a price", () => {
    expect(() => render(<StampPrice mrpPaise={2000} packLabel="30 tablets" />)).toThrow(RangeError);
  });
});

describe("PriceInline", () => {
  it("shows the struck MRP and the price in solid mono with sans commas", () => {
    const { container } = render(<PriceInline mrpPaise={117900} packLabel="30 tablets" />);
    expect(container.querySelector("span.price-inline > s")?.textContent).toBe("MRP ₹1,179");
    expect(container.querySelector("span.price-inline > b")?.textContent).toBe("₹1,159");
    expect(container.querySelectorAll("span.cm")).toHaveLength(2);
  });

  it("reads as Printed MRP, then our price, with the hidden words outside s and b", () => {
    const { container } = render(<PriceInline mrpPaise={117900} packLabel="30 tablets" />);
    expect(container.querySelector("span.price-inline")?.textContent).toBe(
      "Printed MRP ₹1,179, our price ₹1,159",
    );
    expect(container.querySelectorAll("span.price-inline > span.sr-only")).toHaveLength(2);
    expect(container.querySelector("s .sr-only, b .sr-only")).toBeNull();
  });
});

describe("Rupees", () => {
  it("wraps each comma in span.cm", () => {
    const { container } = render(<Rupees paise={10000000} />);
    expect(container.textContent).toBe("₹1,00,000");
    expect(container.querySelectorAll("span.cm")).toHaveLength(2);
  });

  it("has no span for amounts without commas", () => {
    const { container } = render(<Rupees paise={38700} />);
    expect(container.querySelector("span.cm")).toBeNull();
    expect(container.textContent).toBe("₹387");
  });
});
