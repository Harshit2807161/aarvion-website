import { ROUTES } from "@/config/routes";

/** A real sign-in link back to the checkout: this layout mounts no account pill to answer `openLogin`. */
export const LOGIN_HREF = `${ROUTES.login}?next=${encodeURIComponent(ROUTES.checkout)}`;
