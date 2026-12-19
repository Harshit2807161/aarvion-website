import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Rupees } from "./rupees";
import { PriceInline, StampPrice } from "./stamp-price";

describe("StampPrice", () => {
  it("stamps the whole pack: the struck MRP and the price are for the same 3 strips", () => {
    const { container } = render(<StampPrice mrpPaise={40700} packLabel="Strip of 14 tablets" />);
    expect(container.querySelector("p.stamp")).not.toBeNull();
    expect(container.querySelector("s.stamp-mrp")?.textContent).toBe("MRP ₹1,221");
    expect(container.querySelector(".off")?.textContent).toBe(", 30% off");
    expect(container.querySelector(".stamp-price .dm")?.textContent).toBe("₹854");
    expect(container.querySelector(".stamp-price")?.textContent).toBe(", our price ₹854");
  });

  it("stamps a single bottle at its own MRP", () => {
    const { container } = render(<StampPrice mrpPaise={20900} packLabel="5 ml" />);
    expect(container.querySelector("s.stamp-mrp")?.textContent).toBe("MRP ₹209");
    expect(container.querySelector(".stamp-price .dm")?.textContent).toBe("₹146");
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
    expect(container.querySelector("span.price-inline > b")?.textContent).toBe("₹825");
    expect(container.querySelectorAll("span.cm")).toHaveLength(1);
  });

  it("reads as MRP, then our price, with the hidden words outside s and b", () => {
    const { container } = render(<PriceInline mrpPaise={117900} packLabel="30 tablets" />);
    expect(container.querySelector("span.price-inline")?.textContent).toBe(
      "MRP ₹1,179, our price ₹825",
    );
    expect(container.querySelectorAll("span.price-inline > span.sr-only")).toHaveLength(1);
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
