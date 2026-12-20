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

const SUB = "How to reach Aarvion Pharmaceuticals.";

export const metadata = legalMetadata("Contact", SUB);

/** /contact: customer care, the address, the licence and GSTIN, and where to complain. */
export default function ContactPage() {
  const { storeName, address } = SITE_CONFIG;
  return (
    <LegalPage title="Contact" sub={SUB}>
      <LegalSection title="Customer care">
        <CustomerCare />
        <p>For an order question, include your order number.</p>
      </LegalSection>

      <LegalSection title="Who you are buying from">
        <p>
          {storeName}, {address.join(" ")}
        </p>
        <LegalDetails />
      </LegalSection>

      <LegalSection title="Complaints">
        <p>
          To raise a complaint, see <Link href={ROUTES.legal.grievance}>Complaints</Link>.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
