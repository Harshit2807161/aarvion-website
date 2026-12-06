import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { formatRupees } from "@/lib/format/rupees";
import { requireDevRoute } from "@/server/dev-only";
import { readFakeOrderAmount } from "@/server/providers/fake-payments";
import { PayButtons } from "./pay-buttons";

export const metadata: Metadata = { title: "Test payment (dev)", robots: { index: false } };

// `instant = false`: connection() must run before the guard, so this page blocks instead of
// prerendering (as /dev/styleguide). src/proxy.ts gives production its 404; requireDevRoute() is
// the backstop.
export const instant = false;

const NUMBER = /^AAR-\d{4}-\d{5,}$/;

/**
 * Dev-only `/dev/pay/[gatewayOrderId]?number=AAR-…`: where the checkout sends a prepaid order when
 * the gateway is the fake one (key id `"fake"`), so e2e and previews run the whole
 * pay-and-verify path without Razorpay. Shows the amount, then Pay or Fail.
 */
export default async function DevPayPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ number?: string | string[] }>;
}) {
  await connection();
  requireDevRoute();
  const { id } = await params;
  const { number } = await searchParams;
  if (typeof number !== "string" || !NUMBER.test(number)) notFound();
  const amount = await readFakeOrderAmount(id);
  if (amount === null) notFound();
  return (
    <main className="wrap flex flex-col gap-4 py-10">
      <h1 className="h-section">Test payment</h1>
      <p>
        Order <span className="mono">{number}</span>
      </p>
      <p className="place-total">
        <span>Amount</span>
        <b className="mono">{formatRupees(amount)}</b>
      </p>
      <PayButtons gatewayOrderId={id} number={number} />
    </main>
  );
}
