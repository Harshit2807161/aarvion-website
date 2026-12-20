import type { Metadata } from "next";
import { OrderDetail } from "@/components/admin/order-detail";
import { smsOffered } from "@/server/notifications/sms-config";

export const metadata: Metadata = { title: "Order" };

/** One order for staff. The shell supplies `main#main`; the order loads after hydration, behind the gate. */
export default async function AdminOrderPage({ params }: { params: Promise<{ number: string }> }) {
  const { number } = await params;
  return <OrderDetail number={number} smsOffered={smsOffered()} />;
}
