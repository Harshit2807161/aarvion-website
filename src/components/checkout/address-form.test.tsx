import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LiveRegion } from "@/components/feedback/live-region";
import { STATES, UNION_TERRITORIES } from "@/lib/india-states";
import { AddressForm } from "./address-form";
import { addAddress } from "./checkout-api";

vi.mock("./checkout-api", () => ({ addAddress: vi.fn() }));
const add = vi.mocked(addAddress);

const FILLED = {
  "Full name": "Asha Verma",
  "Mobile number": "98765 43210",
  "Flat, house no., building": "B-12, Green Park",
  "Area, street, sector": "Near the market",
  Pincode: "110016",
  "City or town": "New Delhi",
} as const;

function setup() {
  const onSaved = vi.fn();
  const onCancel = vi.fn();
  const view = render(
    <>
      <AddressForm onSaved={onSaved} onCancel={onCancel} onLimit={vi.fn()} />
      <LiveRegion />
    </>,
  );
  return { onSaved, onCancel, ...view };
}
const fill = async (values: Record<string, string>) => {
  for (const [label, value] of Object.entries(values)) {
    await userEvent.type(screen.getByLabelText(label), value);
  }
};
const fillAll = async () => {
  await fill(FILLED);
  await userEvent.selectOptions(screen.getByLabelText("State or union territory"), "Delhi");
};
const save = () => userEvent.click(screen.getByRole("button", { name: "Save and deliver here" }));

beforeEach(() => {
  vi.resetAllMocks();
});

describe("the form", () => {
  it("has the prototype's labels, autocomplete tokens and hint", () => {
    setup();
    const by = (label: string) => screen.getByLabelText(label);
    expect(by("Full name").getAttribute("autocomplete")).toBe("name");
    expect(by("Mobile number").getAttribute("autocomplete")).toBe("tel-national");
    expect(by("Flat, house no., building").getAttribute("autocomplete")).toBe("address-line1");
    expect(by("Area, street, sector").getAttribute("autocomplete")).toBe("address-line2");
    expect(by("Landmark (optional)")).toBeInTheDocument();
    expect(by("Pincode").getAttribute("autocomplete")).toBe("postal-code");
    expect(by("City or town").getAttribute("autocomplete")).toBe("address-level2");
    expect(by("State or union territory").getAttribute("autocomplete")).toBe("address-level1");
    expect(document.querySelector(".prefix")?.textContent).toBe("+91");
    expect(screen.getByText("Delivery is free to any valid pincode in India.")).toBeInTheDocument();
    expect(by("Pincode").getAttribute("aria-describedby")).toBe("co-pin-hint");
    expect(screen.getByLabelText("Make this my default address")).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    // 28 states and 8 union territories under their group labels, plus the placeholder.
    const groups = [...document.querySelectorAll("#co-state optgroup")];
    expect(groups.map((g) => [g.getAttribute("label"), g.children.length])).toEqual([
      ["States", 28],
      ["Union territories", 8],
    ]);
    expect(document.querySelector("#co-state option")?.textContent).toBe("Choose one");
  });
});

describe("validation", () => {
  it("an empty submit shows one focused summary listing every required field, and no field alerts", async () => {
    setup();
    await save();
    const summary = document.querySelector<HTMLElement>(".errsum")!;
    expect(summary.querySelector(".errsum-title")?.textContent).toBe("There are 7 problems");
    expect([...summary.querySelectorAll("a")].map((a) => a.textContent)).toEqual([
      "Enter the name of the person receiving the order.",
      "Enter a mobile number the courier can call.",
      "Enter the flat, house number or building.",
      "Enter the area, street or sector.",
      "Enter the 6-digit pincode.",
      "Enter the city or town.",
      "Choose the state or union territory.",
    ]);
    expect(document.activeElement).toBe(summary);
    expect(document.querySelectorAll("[role=alert]")).toHaveLength(0);
    expect(document.querySelectorAll("form [aria-invalid=true]")).toHaveLength(7);
    expect(add).not.toHaveBeenCalled();
  });

  it("a mobile number that does not start 6 to 9 is the only error, on its field, which takes focus", async () => {
    setup();
    await fillAll();
    const mobile = screen.getByLabelText("Mobile number");
    await userEvent.clear(mobile);
    await userEvent.type(mobile, "51234 56789");
    await save();
    expect(document.querySelector(".errsum")).toBeNull();
    expect(mobile.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById("co-mobile-err")?.textContent).toBe(
      "Enter a 10-digit mobile number that starts with 6, 7, 8 or 9.",
    );
    expect(document.querySelectorAll("form [aria-invalid=true]")).toHaveLength(1);
    expect(document.activeElement).toBe(mobile);
    expect(add).not.toHaveBeenCalled();
  });

  it("the pincode field takes digits only, six at most", async () => {
    setup();
    const pin = screen.getByLabelText("Pincode");
    await userEvent.type(pin, "11 00-16789");
    expect(pin).toHaveValue("110016");
  });

  it("an error clears as the customer corrects the field", async () => {
    setup();
    await save();
    const city = screen.getByLabelText("City or town");
    expect(city.getAttribute("aria-invalid")).toBe("true");
    await userEvent.type(city, "Jaipur");
    expect(city.getAttribute("aria-invalid")).toBeNull();
  });

  it("keeps the fields' alerts off once a summary has spoken, even as the errors fall to one", async () => {
    setup();
    await save();
    expect(document.querySelector(".errsum")).not.toBeNull();
    await fill(Object.fromEntries(Object.entries(FILLED).filter(([k]) => k !== "City or town")));
    await userEvent.selectOptions(screen.getByLabelText("State or union territory"), "Delhi");
    // Only the city is still wrong: it must not start announcing itself mid-correction.
    expect(document.querySelectorAll("form [aria-invalid=true]")).toHaveLength(1);
    expect(document.querySelectorAll("[role=alert]")).toHaveLength(0);
  });

  it("groups the states and the union territories from the lib's own lists", () => {
    setup();
    const groups = [...document.querySelectorAll("#co-state optgroup")];
    expect(groups.map((g) => g.children.length)).toEqual([STATES.length, UNION_TERRITORIES.length]);
    expect(groups[1]!.firstElementChild?.textContent).toBe(UNION_TERRITORIES[0]);
  });
});
