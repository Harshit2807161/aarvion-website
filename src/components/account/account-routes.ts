/**
 * The account's sections and where each lives. The rail, the shell's `current` prop and the
 * sections' pages all read this one map; the prescriptions and orders URLs are also in `ROUTES`
 * (the rest of the store links to those two), and the test pins them equal.
 */
export const ACCOUNT_ROUTES = {
  profile: "/account",
  addresses: "/account/addresses",
  prescriptions: "/account/prescriptions",
  orders: "/account/orders",
  privacy: "/account/privacy",
} as const;

export type AccountSection = keyof typeof ACCOUNT_ROUTES;

/** The rail's order, top to bottom (left to right on a phone). */
export const ACCOUNT_SECTIONS: readonly AccountSection[] = [
  "profile",
  "addresses",
  "prescriptions",
  "orders",
  "privacy",
];
