import { ACCOUNT_ROUTES } from "../../src/components/account/account-routes";
import { ROUTES } from "../../src/config/routes";

/** The pages the site-wide e2e checks (links, copy) start from. Add a page here when its task lands. */
export const START_PAGES: string[] = [
  "/",
  ROUTES.category("cardiology"),
  ROUTES.category("urology"),
  ROUTES.contact,
  ROUTES.bulkOrders,
  ROUTES.login,
  ...Object.values(ROUTES.legal),
  ROUTES.product("sacuwin-100"),
  ROUTES.cart,
  ROUTES.uploadRx,
  ROUTES.checkout,
  ROUTES.orders,
  ROUTES.account,
  ACCOUNT_ROUTES.addresses,
  ACCOUNT_ROUTES.privacy,
];
