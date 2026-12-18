import { render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { mockSearchParams } from "../../../tests/helpers/navigation-mocks";
import { BulkEnquiryLoader } from "./bulk-enquiry-loader";

const PRODUCTS = [{ slug: "sacuwin-100", name: "Sacuwin 100" }];
const box = () => screen.getByLabelText("What do you need?");

afterEach(() => {
  mockSearchParams.value = new URLSearchParams();
});

it("starts the request with the product named by ?product=", () => {
  mockSearchParams.value = new URLSearchParams("product=sacuwin-100");
  render(<BulkEnquiryLoader products={PRODUCTS} />);
  expect(box()).toHaveValue("Product: Sacuwin 100\n");
});

it.each(["", "product=not-a-product"])("leaves the request empty for %j", (query) => {
  mockSearchParams.value = new URLSearchParams(query);
  render(<BulkEnquiryLoader products={PRODUCTS} />);
  expect(box()).toHaveValue("");
});
