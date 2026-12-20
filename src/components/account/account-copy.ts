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
  // NEW (the plan's wording): awaiting owner approval.
  noAddresses: "No saved addresses yet",
  // NEW (the plan's wording): awaiting owner approval.
  alreadyRemoved: "This address was already removed.",
  // NEW (the plan's wording): awaiting owner approval.
  undoFull: "Your address book is full, so the address couldn’t be put back.",
  // NEW: awaiting owner approval.
  bookFull: "You have 10 saved addresses, the most we keep. Remove one to add another.",
  // NEW: awaiting owner approval.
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
  // NEW, Sign in with Google (awaiting owner approval).
  google: "Google",
  googleOn: "Connected",
  googleOff: "Not connected. Choose “Continue with Google” when you sign in to connect it.",
  googleDisconnect: "Disconnect",
  googleDisconnecting: "Disconnecting…",
  googleGone: "Google disconnected.",
  // Why Google can come back, for the account's email (security review of #572): Google runs a Gmail
  // address, and may run another one for an organisation (Google Workspace).
  googleRelinkGmail:
    "While your account email is this Gmail address, signing in with that Google account connects it again. To stop that, change your email.",
  googleRelinkOther:
    "If your organisation runs this email address on Google Workspace, signing in with that Google account connects it again; otherwise it needs an email code first. To stop that, change your email.",
  googleNeedsEmail: "Add an email first, so you can still sign in without Google.",
  mobile: "Mobile",
  email: "Email",
  verified: "Verified",
  notAdded: "Not added yet",
  channelsNote:
    "You can sign in with either one. Each changes only after we verify it with a code.",
  // NEW, SMS off (awaiting owner approval): the panel shows the email row alone.
  channelsNoteEmail: "You sign in with your email. It changes only after we verify it with a code.",
  // NEW, SMS off, an account with no email yet (awaiting owner approval).
  channelsNoteAddEmail:
    "Add your email to sign in next time. We save it after we verify it with a code.",
  // NEW: the server refused the name (400), the save button while it runs, and a 429 on a save.
  nameInvalid: "Enter your full name, at least 2 letters.",
  saving: "Saving…",
  saveRateLimited: (wait: string) => `Too many changes in a short time. Try again in ${wait}.`,
  // The channel rows (account.html `[data-channel]`, flows.js): "Change", "Add email", the labels,
  // "Code sent to", "Verify", the mismatch line and two toasts are the prototype's. These are the
  // PLAN's words, still awaiting owner approval: addMobile, toastMobileAdded, toastEmailChanged,
  // signedOutElsewhere, unchangedMobile, unchangedEmail, takenMobile, takenEmail, mobileRequired
  // (the prototype's required message). Marked NEW below: the reauth, staff and Checking… lines.
  change: "Change",
  changeMobileSr: " mobile number",
  addMobile: "Add mobile",
  addEmail: "Add email",
  newMobileLabel: "New mobile number",
  mobileRequired: "Enter the new 10-digit mobile number.",
  codeSentTo: "Code sent to",
  cancel: "Cancel",
  verify: "Verify",
  verifying: "Checking…", // NEW: awaiting owner approval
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
  signedOutElsewhere: " We signed you out on other devices.", // joined to the toast after a full stop
  // NEW (awaiting owner approval): the server wants a sign-in from the last 10 minutes before it adds or changes a channel.
  reauth: "For your security, sign in again first. We’ll send the code once you’re back.",
  // NEW: a staff account asked to add or change a channel (403 staff_account); staff change their
  // sign-in details through the team, not here.
  staffAccount:
    "Staff accounts can’t change their sign-in details here. Please ask the Aarvion team.",
  // The privacy section (P9; account.html `#panel-privacy`, flows.js). The heading, box titles, labels, small
  // print, toasts, the deletion paragraph, "Request deletion" and "Keep my account" are the prototype's; the
  // rest is NEW: the plan's lines (consents, the export button and its limit, the 30-day wording) and the
  // wording the build added (marked NEW per string in docs/owner/copy-approvals.md).
  privacyTitle: "Privacy",
  privacySub: "Your data and the messages you get from us.",
  messagesTitle: "Messages from Aarvion",
  newsLabel: "Tell me about new Aarvion medicines by SMS and email",
  newsLabelEmail: "Tell me about new Aarvion medicines by email", // NEW, SMS off: awaiting owner approval
  newsNote:
    "Sign-in codes and updates about your orders are always sent. This covers everything else, and it’s off unless you turn it on.",
  newsOn: "You’ll hear about new Aarvion medicines",
  newsOff: "We won’t send you news about new medicines",
  // NEW: the plan's consents box.
  agreedTitle: "What you agreed to",
  // NEW: the plan's Terms line (a link).
  termsLink: "Terms of Use",
  // NEW: the plan's Terms line (a link).
  policyLink: "Privacy Policy",
  // NEW: the plan's Terms line, version and date.
  termsTail: (version: string, day: string) => ` (version ${version}), accepted ${day}`,
  // NEW: the plan's 18+ line.
  adultLine: (day: string) => `You confirmed you are 18 or older on ${day}`,
  // NEW: no consent record on file.
  notRecorded: "Not recorded",
  exportTitle: "Download your data",
  exportBody: "Get a copy of your profile, addresses, orders and prescription records.",
  // NEW: the plan's download button.
  exportButton: "Download a copy",
  // NEW: its busy word.
  exporting: "Preparing your file…",
  // NEW: the 5 a day limit.
  exportLimited: (wait: string) =>
    `You can download your data 5 times a day. Try again in ${wait}.`,
  // NEW: a failed export.
  exportFailed: "We couldn’t prepare your file. Please try again.",
  // NEW: a 409 export_too_large.
  exportTooLarge: "Your data is too large to download here. Contact us and we’ll send it to you.",
  // NEW: spoken when the download starts.
  exportReady: "Your file is ready",
  deleteTitle: "Delete your account",
  deleteBody:
    "We delete your profile, addresses and saved prescriptions. Some records, such as order records, may have to be kept for as long as the law requires; we’ll tell you which.",
  deleteButton: "Request deletion",
  deleteDialogTitle: "Delete your account?",
  // NEW: the plan's 30-day wording (owner question).
  deleteDialogBody:
    "We’ll review your request and finish it within 30 days. You can keep using your account until then.",
  deleteGo: "Request deletion",
  deleteKeep: "Keep my account",
  // The prototype's close button label (account.html `#delete-dialog`, `aria-label="Close"`).
  deleteClose: "Close",
  deleting: "Requesting…",
  // NEW: the plan's status line (owner question on 30 days).
  deleteStatus: (day: string) => `Deletion requested on ${day}. We’ll finish it within 30 days.`,
  // NEW: a refusal for an open order.
  deleteRefusedOrders:
    "We couldn’t delete your account because an order is still open. Ask again once it’s delivered or cancelled.",
  // NEW: a refusal, other reasons (with the link and tail).
  deleteRefusedHead: "We couldn’t delete your account. ",
  // NEW: the link in that sentence.
  deleteRefusedLink: "Contact us",
  // NEW: the end of that sentence.
  deleteRefusedTail: " for help.",
  // NEW: a 429 on the request (3 a day).
  deleteLimited: (wait: string) => `You’ve asked a few times today. Try again in ${wait}.`,
  // NEW: a request that did not go through.
  deleteFailed: "We couldn’t send your request. Please try again.",
} as const;
