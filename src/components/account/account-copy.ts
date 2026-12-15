/**
 * Customer-facing strings of the account shell (Phase P). Pure and import-free, so the server
 * shell reads them without a client module. `rail` and the five labels are the prototype's
 * (account.html); the rest are NEW and wait for the owner's approval (docs/owner/copy-approvals.md).
 */
export const ACCOUNT_COPY = {
  // NEW: the prototype's band says "Hello, <name>", which a static server shell cannot know.
  title: "Account",
  rail: "Your account",
  profile: "Profile",
  addresses: "Addresses",
  prescriptions: "Prescriptions",
  orders: "Orders",
  privacy: "Privacy",
  // NEW: the signed-out panel's default title and its button (a section can word its own title).
  signedOutTitle: "Sign in to see your account",
  signIn: "Sign in",
  // NEW: the static fallback while a section asks the session, and a failed read with its retry.
  loading: "Loading your account…",
  failed: "We couldn’t load this page. Check your connection and try again.",
  retry: "Try again",
} as const;
