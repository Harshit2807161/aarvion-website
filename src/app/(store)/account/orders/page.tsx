import type { Metadata } from "next";
import { ORDER_COPY } from "@/components/orders/order-copy";
import { OrderList } from "@/components/orders/order-list";
import { OperateShell } from "@/components/shell/operate-shell";

export const metadata: Metadata = { title: ORDER_COPY.list.title, robots: { index: false } };

/**
 * /account/orders: a static shell (the band and the sheet). The customer's orders are per-user, so
 * `OrderList` loads them on the client after hydration; the page never reads the session or an
 * order on the server.
 */
export default function OrdersPage() {
  return (
    <OperateShell title={ORDER_COPY.list.title}>
      <OrderList />
    </OperateShell>
  );
}
