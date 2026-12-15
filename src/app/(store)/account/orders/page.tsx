import type { Metadata } from "next";
import { ACCOUNT_COPY } from "@/components/account/account-copy";
import { AccountShell } from "@/components/account/account-shell";
import { ORDER_COPY } from "@/components/orders/order-copy";
import { OrderList } from "@/components/orders/order-list";

export const metadata: Metadata = { title: ORDER_COPY.list.title, robots: { index: false } };

/**
 * /account/orders: a static shell (the band, the account rail and the sheet). The customer's
 * orders are per-user, so `OrderList` loads them on the client after hydration; the page never
 * reads the session or an order on the server.
 */
export default function OrdersPage() {
  return (
    <AccountShell current="orders">
      <div className="tab-head">
        <h2>{ACCOUNT_COPY.orders}</h2>
      </div>
      <OrderList />
    </AccountShell>
  );
}
