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
  // The addresses section (`/account/addresses`). From the prototype (account.html
  // `#panel-addresses`, flows.js), verbatim: the heading, "Add address", the line after the count,
  // "New address", "Edit address", "Save address", "Default", "Edit", "Set as default", "Remove",
  // the screen-reader suffixes, the five toasts and "Undo". The plan's wording, which the owner
  // approves: `noAddresses`, `alreadyRemoved`, `undoFull`. NEW: `bookFull`, `actionFailed`.
  addAddress: "Add address",
  addressesSaved: "saved. The default is picked first at checkout.",
  addressNew: "New address",
  addressEdit: "Edit address",
  saveAddress: "Save address",
  defaultTag: "Default",
  edit: "Edit",
  setDefault: "Set as default",
  remove: "Remove",
  editFor: (name: string) => ` ${name}’s address`,
  setDefaultFor: (name: string) => `: ${name}`,
  removeFor: (name: string) => ` ${name}’s address`,
  addressSaved: "Address saved",
  addressUpdated: "Address updated",
  nowDefault: (name: string) => `${name}’s address is now the default`,
  addressRemoved: "Address removed",
  undo: "Undo",
  noAddresses: "No saved addresses yet",
  alreadyRemoved: "This address was already removed.",
  undoFull: "Your address book is full, so the address couldn’t be put back.",
  bookFull: "You have 10 saved addresses, the most we keep. Remove one to add another.",
  actionFailed: "We couldn’t do that. Check your connection and try again.",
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
  // The channel rows (account.html `[data-channel]`, flows.js): the button, field and toast words
  // are the prototype's, except where marked NEW. Plan wording: "Add mobile", "Mobile number
  // added and verified", "Email changed and verified", the other-devices suffix, "already your".
  change: "Change",
  changeMobileSr: " mobile number",
  addMobile: "Add mobile",
  addEmail: "Add email",
  newMobileLabel: "New mobile number",
  mobileRequired: "Enter the new 10-digit mobile number.",
  codeSentTo: "Code sent to",
  cancel: "Cancel",
  verify: "Verify",
  verifying: "Checking…",
  mismatch: "That code doesn’t match. Check it and try again.",
  unchangedMobile: "That’s already your number.",
  unchangedEmail: "That’s already your email.",
  takenMobile: "This number is linked to another Aarvion account.",
  takenEmail: "This email is linked to another Aarvion account.",
  sentAnnounce: (to: string) => `We sent a 6-digit code to ${to}.`,
  toastMobileChanged: "Mobile number changed and verified",
  toastMobileAdded: "Mobile number added and verified",
  toastEmailChanged: "Email changed and verified",
  toastEmailAdded: "Email added and verified",
  signedOutElsewhere: " We signed you out on other devices.",
  // NEW: the server wants a sign-in from the last 10 minutes before it adds or changes a channel.
  reauth: "For your security, sign in again to change this. We’ll send the code once you’re back.",
} as const;
