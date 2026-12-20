import Link from "next/link";
import { LegalPage, LegalSection, legalMetadata } from "@/components/legal/legal-page";
import { ROUTES } from "@/config/routes";
import { smsOffered } from "@/server/notifications/sms-config";

const SUB = "Delivery charges, when an order ships, and how you pay.";

export const metadata = legalMetadata("Shipping", SUB);

/**
 * /legal/shipping. No COD cap constant exists in the code yet, so "₹5,000" is written here;
 * move it to config when checkout adds one. No delivery time is promised (owner). The shipped SMS and
 * email both carry the courier and the AWB; only an email may add a tracking link, so none is promised.
 */
export default function ShippingPage() {
  return (
    <LegalPage title="Shipping" sub={SUB}>
      <LegalSection title="Delivery charge and area">
        <p>Delivery is free on every order, to any valid 6-digit pincode in India.</p>
      </LegalSection>

      <LegalSection title="When your order ships">
        <p>
          An order ships only after a pharmacist approves its prescription. When it ships, we send
          you the courier’s name and tracking number by {smsOffered() ? "SMS or email" : "email"}.
          See the <Link href={ROUTES.legal.prescription}>Prescription policy</Link>.
        </p>
      </LegalSection>

      <LegalSection title="Delivery times">
        <p>
          We do not promise a delivery time. Once you have the courier’s name and tracking number,
          you can ask the courier where your parcel is. Your order page shows the order’s status.
        </p>
      </LegalSection>

      <LegalSection title="Paying on delivery">
        <p>Cash on delivery is available for orders up to ₹5,000.</p>
      </LegalSection>

      <LegalSection title="Problems with a delivery">
        <p>
          If a medicine arrives damaged, wrong or expired, see{" "}
          <Link href={ROUTES.legal.returns}>Refunds and cancellation</Link>.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
