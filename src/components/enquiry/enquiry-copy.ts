/**
 * The bulk-order page's words (B1). Built copy, awaiting owner approval
 * (`docs/owner/copy-approvals.md`, "B1"). Pure: no React.
 */
export const ENQUIRY_COPY = {
  title: "Bulk orders",
  sub: "For clinics, hospitals, pharmacies and other buyers who need larger quantities.",
  intro: "Tell us what you need and how to reach you, and we will get back to you.",
  labels: {
    name: "Your name",
    phone: "Mobile number",
    email: "Email address",
    request: "What do you need?",
  },
  hints: {
    phone: "10 digits. +91 is optional.",
    request: "The medicines, how many packs and how often. 10 to 2,000 characters.",
  },
  required: {
    name: "Enter your name.",
    phone: "Enter your mobile number.",
    email: "Enter your email address.",
    request: "Tell us what you need.",
  },
  invalidName: "Enter your full name, at least 2 letters.",
  invalidPhone: "Enter a 10-digit mobile number that starts with 6, 7, 8 or 9.",
  invalidEmail: "Enter an email address like name@example.com.",
  tooShort: "Write at least 10 characters.",
  tooLong: (n: number) => `Use ${n.toLocaleString("en-IN")} characters or fewer.`,
  badChars: "Remove any characters that can’t be printed, such as invisible ones.",
  /** The request box's first line when the buyer came from a product page. */
  productLine: (name: string) => `Product: ${name}\n`,
  submit: "Send enquiry",
  sending: "Sending",
  notice: "We use your name, mobile number and email only to reply to this enquiry. See our",
  privacyLink: "privacy policy",
  sentTitle: "Thank you. We have your enquiry.",
  sentBody: "We will contact you on the mobile number or email address you gave.",
  backToShop: "Back to the shop",
  rejected: "We couldn’t accept these details. Check them and try again.",
  /** A 400 that names a field the page's own checks passed: the reason is the server's to know. */
  refusedField: {
    name: "We couldn’t accept this name. Check it and try again.",
    phone: "We couldn’t accept this mobile number. Check it and try again.",
    email: "We couldn’t accept this email address. Check it and try again.",
    request: "We couldn’t accept this request. Check it and try again.",
  },
  rateLimited: (sec?: number) =>
    sec && sec > 60
      ? `You have sent several enquiries in a short time. Try again in about ${Math.ceil(sec / 60)} minutes.`
      : "You have sent several enquiries in a short time. Try again in a minute.",
  failed: "We couldn’t send your enquiry. Check your connection and try again.",
} as const;
