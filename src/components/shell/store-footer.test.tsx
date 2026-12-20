import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SITE_CONFIG, type SiteConfig } from "@/config/site";
import type { Category } from "@/server/catalogue/schema";
import { StoreFooter } from "./store-footer";

const categories: Category[] = [
  { slug: "cardiology", name: "Heart care", status: "live", sortOrder: 0 },
  { slug: "diabetology", name: "Diabetes care", status: "live", sortOrder: 1 },
  { slug: "ophthalmology", name: "Eye care", status: "live", sortOrder: 2 },
  { slug: "respiratory", name: "Respiratory care", status: "live", sortOrder: 3 },
];

const href = (name: string) => screen.getByRole("link", { name }).getAttribute("href");

describe("StoreFooter", () => {
  it("is the contact landmark with the four column headings", () => {
    const { container } = render(<StoreFooter categories={categories} />);
    const foot = container.querySelector("footer.foot");
    expect(foot?.id).toBe("contact");
    for (const h of ["Shop by category", "Help and policies", "Company", "Contact"]) {
      expect(screen.getByRole("heading", { name: h })).toBeInTheDocument();
    }
  });

  it("links each live category, then All medicines", () => {
    render(<StoreFooter categories={categories} />);
    expect(href("Heart care")).toBe("/category/cardiology");
    expect(href("Diabetes care")).toBe("/category/diabetology");
    expect(href("Eye care")).toBe("/category/ophthalmology");
    expect(href("Respiratory care")).toBe("/category/respiratory");
    expect(href("All medicines")).toBe("/#medicines");
  });

  it("only lists the categories it is given", () => {
    render(<StoreFooter categories={categories.slice(0, 1)} />);
    expect(screen.queryByRole("link", { name: "Eye care" })).toBeNull();
  });

  it("links the help and policy pages", () => {
    render(<StoreFooter categories={categories} />);
    expect(href("How ordering works")).toBe("/#how");
    expect(href("Questions")).toBe("/#questions");
    expect(href("Track an order")).toBe("/account/orders");
    expect(href("Refunds and cancellation")).toBe("/legal/returns-cancellation");
    expect(href("Shipping")).toBe("/legal/shipping");
    expect(href("Prescription policy")).toBe("/legal/prescription-policy");
    expect(href("Privacy policy")).toBe("/legal/privacy");
    expect(href("Terms of use")).toBe("/legal/terms");
    expect(href("Complaints")).toBe("/legal/grievance");
    expect(href("Your account")).toBe("/account");
    expect(href("Contact")).toBe("/contact");
  });

  it("has no Win2Age link: no product photo shows a Win2Age pack (owner, 2026-12-19)", () => {
    const { container } = render(<StoreFooter categories={categories} />);
    expect(container.textContent).not.toMatch(/win2age/i);
    expect(container.querySelector('a[href*="faq-win2age"]')).toBeNull();
  });

  it("holds no placeholder line: every item in its lists is a link", () => {
    const { container } = render(<StoreFooter categories={categories} />);
    const items = container.querySelectorAll("nav li");
    expect(items.length).toBeGreaterThan(8);
    for (const li of items) {
      expect(li.querySelector("a"), li.textContent!).not.toBeNull();
    }
  });

  it("shows the reversed logo, the about line, and the store name and full address", () => {
    const { container } = render(<StoreFooter categories={categories} />);
    expect(container.querySelector(".foot-logo img")?.getAttribute("src")).toBe(
      "/brand/aarvion-logo-reversed.svg",
    );
    expect(container.querySelector(".foot-about")?.textContent).toBe(
      "Aarvion’s own prescription medicines, sold by Aarvion. A pharmacist checks every prescription before an order is packed.",
    );
    expect(container.querySelector("address")?.textContent).toBe(
      "Aarvion PharmaceuticalsPlot No. 70, Second Floor, Functional Industrial Estate,Patparganj, New Delhi 110092",
    );
  });

  it("shows customer care, the drug licence and the GSTIN, and nobody by name", () => {
    const { container } = render(<StoreFooter categories={categories} />);
    const facts = [...container.querySelectorAll(".foot-dl > div")].map((d) => [
      d.querySelector("dt")!.textContent,
      d.querySelector("dd")!.textContent,
    ]);
    expect(facts).toEqual([
      ["Phone", "+91 99119 70955"],
      ["Email", "aarvionpharmaceuticals@gmail.com"],
      ["Hours", "9 AM to 5 PM"],
      ["Drug licence no.", "WLF21B2025DL000397"],
      ["GSTIN", "07AROPK1998E1ZD"],
    ]);
    expect(container.textContent).not.toMatch(/grievance|registered pharmacist|retail licence/i);
  });

  it("offers cash on delivery only while online payments are off", () => {
    const { container } = render(<StoreFooter categories={categories} />);
    const pay = container.querySelector(".foot-pay")!;
    expect(pay.textContent).toBe("Pay withCash on delivery");
    expect(pay.textContent).not.toMatch(/UPI|Cards|Netbanking|Razorpay/);
  });

  it("lists the online methods once online payments are on", () => {
    const { container } = render(
      <StoreFooter categories={categories} config={{ ...SITE_CONFIG, onlinePayments: true }} />,
    );
    const pay = container.querySelector(".foot-pay")!;
    for (const m of ["UPI", "Cards", "Netbanking", "Cash on delivery"]) {
      expect(pay.textContent).toContain(m);
    }
    expect(pay.textContent).toContain("through Razorpay, or");
  });

  it("prints supplied legal facts and contact details instead of the placeholder", () => {
    const config: SiteConfig = {
      ...SITE_CONFIG,
      drugLicenceNumbers: ["DL-20B-1", "DL-21B-2"],
      gstin: "07AAAAA0000A1Z5",
      customerCare: {
        phone: "+91 11 0000 0000",
        email: "care@example.test",
        hours: "9 AM to 5 PM",
      },
    };
    const { container } = render(<StoreFooter categories={categories} config={config} />);
    const dds = [...container.querySelectorAll("dd")].map((d) => d.textContent);
    expect(dds.join(" | ")).toBe(
      "+91 11 0000 0000 | care@example.test | 9 AM to 5 PM | DL-20B-1, DL-21B-2 | 07AAAAA0000A1Z5",
    );
  });

  it("ends with the exact copyright line", () => {
    const { container } = render(<StoreFooter categories={categories} />);
    expect(container.querySelector(".foot-base")?.textContent).toBe(
      "© 2026 Aarvion Pharmaceuticals. Prescription medicines are dispensed only against a valid prescription.",
    );
  });

  it("makes no invented claims", () => {
    const { container } = render(<StoreFooter categories={categories} />);
    expect(container.textContent).not.toMatch(/licensed|certified|rated/i);
  });
});
