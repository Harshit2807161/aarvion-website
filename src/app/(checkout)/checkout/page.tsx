import type { Metadata } from "next";
import { CHECKOUT_COPY as C } from "@/components/checkout/checkout-copy";
import { CheckoutFlow } from "@/components/checkout/checkout-flow";
import { CheckoutPage } from "@/components/checkout/checkout-page";
import { Rail } from "@/components/checkout/rail";
import { OperateShell } from "@/components/shell/operate-shell";
import { ROUTES } from "@/config/routes";
import { googleSignInOffered } from "@/server/auth/google-config";
import { smsOffered } from "@/server/notifications/sms-config";

export const metadata: Metadata = { title: C.title, robots: { index: false } };

/**
 * /checkout: a static shell (the band with its rail, the sheet), inside the `CheckoutFlow` that
 * shares the step state between the rail and the steps. The customer's cart, addresses
 * and prescriptions are per-user, so they load on the client after hydration (`CheckoutPage`);
 * the page never reads the session or any cart on the server.
 */
export default function CheckoutRoute() {
  return (
    <CheckoutFlow>
      <OperateShell title={C.title} back={{ href: ROUTES.cart, label: C.back }} extra={<Rail />}>
        <CheckoutPage smsOffered={smsOffered()} googleOffered={googleSignInOffered()} />
      </OperateShell>
    </CheckoutFlow>
  );
}
