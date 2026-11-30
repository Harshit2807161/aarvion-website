/**
 * Loads the cart drawer on first use (the pill's first plain click, or a hover on the pill as a
 * prefetch), so neither it nor the cart line, summary and copy are in any page's first-load JS.
 * Shaped for `React.lazy`; reached through cart-sync.tsx (see there). One function, so tests can
 * count the loads (`cart-drawer.test.tsx`).
 */
export const loadCartDrawer = () =>
  import("./cart-drawer").then((m) => ({ default: m.CartDrawer }));
