import Link from "next/link";
import {
  CustomerCare,
  LegalDetails,
  LegalPage,
  LegalSection,
  legalMetadata,
} from "@/components/legal/legal-page";
import { ROUTES } from "@/config/routes";
import { SITE_CONFIG } from "@/config/site";

const SUB = "How to raise a complaint with Aarvion Pharmaceuticals.";

export const metadata = legalMetadata("Complaints", SUB);

/**
 * /legal/grievance, shown as "Complaints" (the URL stays for existing links and the sitemap).
 * By the owner's decision no officer is named: never say one exists, and promise no response time.
 */
export default function ComplaintsPage() {
  return (
    <LegalPage title="Complaints" sub={SUB}>
      <LegalSection title="How to raise a complaint">
        <p>Call or email customer care.</p>
        <CustomerCare />
      </LegalSection>

      <LegalSection title="Who you are buying from">
        <p>
          {SITE_CONFIG.storeName}, {SITE_CONFIG.address.join(" ")}
        </p>
        <LegalDetails />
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
