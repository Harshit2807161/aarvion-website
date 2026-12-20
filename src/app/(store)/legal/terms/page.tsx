import Link from "next/link";
import {
  LegalDetails,
  LegalPage,
  LegalSection,
  legalMetadata,
} from "@/components/legal/legal-page";
import { ROUTES } from "@/config/routes";
import { SITE_CONFIG } from "@/config/site";
import { googleSignInOffered } from "@/server/auth/google-config";
import { smsOffered } from "@/server/notifications/sms-config";
import { onlinePaymentsOffered } from "@/server/orders/payments-config";

const SUB = "The terms for using the Aarvion store and ordering medicines.";

export const metadata = legalMetadata("Terms of use", SUB);

/**
 * /legal/terms. Every rule comes from docs/requirements.md (§5, §7), the accepted defaults and
 * the "Prescription validity" ruling in docs/decisions/rulings.md, and SITE_CONFIG; the
 * liability and governing-law terms follow the owner's decisions of 2026-12-19 (Indian law, Delhi
 * courts) and must never exclude a liability the law protects. The prescription rule is stated as a rule, not as a
 * claim about the catalogue [C25]. Bump POLICY_VERSION when the copy changes in substance.
 */
export default function TermsPage() {
  const { storeName, address } = SITE_CONFIG;
  const onlinePayments = onlinePaymentsOffered();
  return (
    <LegalPage title="Terms of use" sub={SUB}>
      <LegalSection title="About these terms">
        <p>
          These terms apply when you use the Aarvion store and order medicines from it. The store is
          run by {storeName}, {address.join(" ")}. In these terms, “Aarvion”, “we” and “us” mean{" "}
          {storeName}.
        </p>
        <LegalDetails />
        <p>
          When you create an account, you agree to these terms and to the{" "}
          <Link href={ROUTES.legal.privacy}>Privacy policy</Link> by ticking a box.
        </p>
      </LegalSection>

      <LegalSection title="Who can order">
        <p>You must be 18 or older to create an account and order. We deliver only within India.</p>
      </LegalSection>

      <LegalSection title="Signing in">
        <p>
          You sign in with a one-time code that we send by {smsOffered() ? "SMS or email" : "email"}
          . Each code expires after 5 minutes. Keep the code private: Aarvion staff will never ask
          you for it.
        </p>
        {googleSignInOffered() ? (
          <p>
            You can also sign in with your Google account. Google tells us your name and email
            address; your Google password stays with Google. You can disconnect Google from your
            account page.
          </p>
        ) : null}
      </LegalSection>

      <LegalSection title="Prescriptions">
        <p>
          A medicine that needs a prescription is sold only against a valid prescription from a
          registered medical practitioner. Our pharmacist checks the prescription for every order
          and may decline it; if that happens, we tell you why.
        </p>
        <p>
          A prescription is valid for 6 months from the date it was written, or until an earlier
          date the pharmacist records when approving it. It is judged on the date you place the
          order, and checked again when the order is confirmed, packed and shipped.
        </p>
      </LegalSection>

      <LegalSection title="Prices">
        <p>
          Each price is 30% off the product’s MRP. It is rounded down to a whole rupee, so it is
          never more than 70% of the MRP. The MRP includes all taxes. The price is worked out again
          on our server when you check out, so if a pack’s MRP changes, our price changes with it.
        </p>
        <p>
          Tablets and capsules that come in strips are sold in packs of at least 30: for example, a
          strip of 10 is sold as a pack of 3 strips, and a strip of 15 as a pack of 2. The product
          page shows what one pack holds, with the MRP and the price of the whole pack. Bottles are
          sold singly.
        </p>
        {onlinePayments ? (
          <p>
            If you pay online, you get a further 10% off the total of the order, and what you pay is
            rounded down to a whole rupee. This does not apply to cash on delivery.
          </p>
        ) : null}
        <p>A refund of an order is the amount you paid for it.</p>
      </LegalSection>

      <LegalSection title="Orders and payment">
        {/* Like the footer, name online methods only while checkout offers them (docs/dev/deploy.md). */}
        {onlinePayments ? (
          <p>
            You can pay online through Razorpay (UPI, cards or netbanking), or by cash on delivery
            for orders up to ₹5,000.
          </p>
        ) : (
          <p>
            You pay by cash on delivery, for orders up to ₹5,000. Online payment is not available
            yet.
          </p>
        )}
        <p>You can order at most 10 packs of any one medicine, and 20 packs in one order.</p>
        {onlinePayments ? (
          <p>
            If you pay online, you pay when you place the order. If we cannot approve the
            prescription, the order is cancelled and your payment is refunded in full.
          </p>
        ) : (
          <p>If we cannot approve the prescription, the order is cancelled.</p>
        )}
      </LegalSection>

      <LegalSection title="Delivery">
        <p>
          Delivery is free to any valid 6-digit pincode in India. An order ships only after the
          pharmacist has approved its prescription.
        </p>
      </LegalSection>

      <LegalSection title="Cancellations and returns">
        <p>
          You can cancel an order until it is packed. Medicines cannot be returned unless they
          arrive damaged, wrong or expired and you tell us within 48 hours of delivery. How
          cancellations, returns and refunds work is set out in our{" "}
          <Link href={ROUTES.legal.returns}>Refunds and cancellation</Link> policy.
        </p>
      </LegalSection>

      <LegalSection title="No medical advice">
        <p>
          The information on this store is not medical advice. Always follow your doctor’s advice
          about your medicines.
        </p>
      </LegalSection>

      <LegalSection title="Liability and governing law">
        <p>
          If we do not do what these terms say, we are responsible for the loss this causes you, as
          long as it is a loss we could both have expected when you placed the order.
        </p>
        <p>We are not responsible for:</p>
        <ul>
          <li>
            delays or failures caused by something we could not reasonably control, such as a flood,
            a strike or a network outage;
          </li>
          <li>harm caused by using a medicine against your doctor’s advice or its label;</li>
          <li>business losses, such as lost profit, if you buy for a business.</li>
        </ul>
        <p>
          Where the law lets us set a limit, the most we pay for a claim about an order is the
          amount of that order.
        </p>
        <p>
          Nothing in these terms limits or excludes a liability that the law does not let us limit
          or exclude. That includes liability for death or injury caused by our negligence, for
          fraud, and for a defective medicine, and your rights under the Consumer Protection Act,
          2019.
        </p>
        <p>
          Indian law applies to these terms. Disputes go to the courts at Delhi. If you are a
          consumer, you can still go to the consumer commission where you live or work.
        </p>
      </LegalSection>

      <LegalSection title="Complaints">
        <p>
          If you have a complaint about the store or an order, see{" "}
          <Link href={ROUTES.legal.grievance}>Complaints</Link> for how to reach customer care.
        </p>
      </LegalSection>

      <LegalSection title="Changes">
        <p>When these terms change, we update this page and the date at the top.</p>
      </LegalSection>
    </LegalPage>
  );
}
