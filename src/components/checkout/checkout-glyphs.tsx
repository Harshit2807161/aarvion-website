/**
 * The prototype's card and pin glyphs (checkout.html sprite), used only by the payment and review
 * steps. Drawn here, like the cart's `TrashIcon`, so the shared icon set, which is first-load code
 * on every page, does not grow for checkout-only icons.
 */
function Glyph({ children }: { children: React.ReactNode }) {
  return (
    <svg
      className="i"
      width={20}
      height={20}
      style={{ "--i-size": "20px" } as React.CSSProperties}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export const CardIcon = () => (
  <Glyph>
    <rect x="3.5" y="6" width="17" height="12" rx="2" />
    <path d="M3.5 10h17M7 14.5h3" />
  </Glyph>
);

export const PinIcon = () => (
  <Glyph>
    <path d="M12 20.5s6.5-5.6 6.5-10.5a6.5 6.5 0 0 0-13 0c0 4.9 6.5 10.5 6.5 10.5z" />
    <circle cx="12" cy="10" r="2.3" />
  </Glyph>
);
