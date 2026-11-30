import type { AddressView } from "../../src/server/account/addresses";

/** A saved address (the shape of `AddressView`): Priya Sharma, Dwarka, New Delhi, unless overridden. */
export function addressView(over: Partial<AddressView> = {}): AddressView {
  return {
    id: "a1",
    name: "Priya Sharma",
    mobile: "9876543210",
    line1: "Flat 302, Sunrise Apartments",
    line2: "Sector 9, Dwarka",
    pincode: "110075",
    city: "New Delhi",
    state: "Delhi",
    isDefault: true,
    ...over,
  };
}
