/**
 * Customer-facing strings of the account shell (Phase P). Pure and import-free, so the server
 * shell reads them without a client module. `rail` and the five labels are the prototype's
 * (account.html); the rest are NEW and wait for the owner's approval (docs/owner/copy-approvals.md).
 */
export const ACCOUNT_COPY = {
  // The plan's static band title (the prototype's "Hello, <name>" needs the session).
  title: "Your account",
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
  failed: "We couldn’t load this. Check your connection and try again.",
  retry: "Try again",
  // The profile section: the heading, its line, the name form and the two read-only rows are the
  // prototype's (account.html `#panel-profile`, flows.js "Profile saved"); the rest is NEW.
  profileTitle: "Profile",
  profileSub: "Your name and how we reach you.",
  nameLabel: "Full name",
  nameRequired: "Enter your full name.",
  saveChanges: "Save changes",
  saved: "Profile saved",
  channelsTitle: "Sign-in and updates",
  mobile: "Mobile",
  email: "Email",
  verified: "Verified",
  notAdded: "Not added yet",
  channelsNote:
    "You can sign in with either one. Each changes only after we verify it with a code.",
  // NEW: the server refused the name (400), the save button while it runs, and a 429 on a save.
  nameInvalid: "Enter your full name, at least 2 letters.",
  saving: "Saving…",
  saveRateLimited: (wait: string) => `Too many changes in a short time. Try again in ${wait}.`,
} as const;
