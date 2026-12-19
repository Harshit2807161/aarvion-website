import Link from "next/link";
import {
  CustomerCare,
  LegalPage,
  LegalSection,
  legalMetadata,
} from "@/components/legal/legal-page";
import { ROUTES } from "@/config/routes";

const SUB = "How to raise a complaint with Aarvion Pharmaceuticals.";

export const metadata = legalMetadata("Complaints", SUB);

/**
 * /legal/grievance, shown as "Complaints" (the URL stays for existing links and the sitemap).
 * Complaints go to customer care. By the owner's decision no officer is named, so never say that
 * one exists, and promise no response time the owner has not given.
 */
export default function ComplaintsPage() {
  return (
    <LegalPage title="Complaints" sub={SUB}>
      <LegalSection title="How to raise a complaint">
        <p>Call or email customer care.</p>
        <CustomerCare />
      </LegalSection>

      <LegalSection title="What to include">
        <ul>
          <li>Your order number, which looks like AAR-YYMM-NNNNN, if it is about an order.</li>
          <li>What happened.</li>
          <li>A phone number or email address we can reply to.</li>
        </ul>
        <p>
          If a medicine arrived damaged, wrong or expired, tell us within 48 hours of delivery. See{" "}
          <Link href={ROUTES.legal.returns}>Refunds and cancellation</Link>.
        </p>
      </LegalSection>

      <LegalSection title="Complaints about your personal data">
        <p>
          Raise these the same way. What we hold and how long we keep it is in the{" "}
          <Link href={ROUTES.legal.privacy}>Privacy policy</Link>.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
