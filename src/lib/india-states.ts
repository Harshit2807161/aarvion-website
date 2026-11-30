/**
 * The 28 states (`STATES`) and 8 union territories (`UNION_TERRITORIES`), `INDIAN_STATES` being both, spelled exactly as the prototype's checkout `<select>`
 * (`design/prototype/pages/checkout.html`). Client-safe: no imports.
 */
export const STATES = [
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chhattisgarh",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
] as const;

/** The 8 union territories. */
export const UNION_TERRITORIES = [
  "Andaman and Nicobar Islands",
  "Chandigarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Delhi",
  "Jammu and Kashmir",
  "Ladakh",
  "Lakshadweep",
  "Puducherry",
] as const;

/** Every state, then every union territory: the values the server accepts. */
export const INDIAN_STATES = [...STATES, ...UNION_TERRITORIES] as const;

export type IndianState = (typeof INDIAN_STATES)[number];
