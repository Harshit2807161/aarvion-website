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
import { googleSignInOffered } from "@/server/auth/google-config";
import { smsOffered } from "@/server/notifications/sms-config";
import { PERSONAL_DATA } from "@/server/privacy/inventory";

const SUB = "How Aarvion Pharmaceuticals collects, uses and protects your personal data.";

export const metadata = legalMetadata("Privacy policy", SUB);

/**
 * /legal/privacy. Every statement comes from docs/requirements.md (§5, §9 Security, §10
 * Privacy), the rulings and the auth code as built; the retention
 * list is the data inventory itself, so it cannot drift from what the store deletes. Say nothing
 * about a deployment choice that is not made yet (the Blob region). Change the copy only from those sources, and bump POLICY_VERSION when it changes in
 * substance.
 */
export default function PrivacyPage() {
  const { storeName, address } = SITE_CONFIG;
  const sms = smsOffered(); // while SMS is off no phone signs in, and MSG91 gets nothing
  const google = googleSignInOffered(); // Google is named only while it signs anyone in
  return (
    <LegalPage title="Privacy policy" sub={SUB}>
      <LegalSection title="Who we are">
        <p>
          The Aarvion store is run by {storeName}, {address.join(" ")}. In this policy, “Aarvion”,
          “we” and “us” mean {storeName}.
        </p>
        <LegalDetails />
      </LegalSection>

      <LegalSection title="What we collect">
        <ul>
          <li>
            The {sms ? "mobile number or email" : "email"} address you sign in with, and your name.
          </li>
          {google ? (
            <li>
              If you sign in with Google: the name, email address and account id Google gives us,
              and whether Google has confirmed the email. We get no Google password, and we keep no
              Google photo or token.
            </li>
          ) : null}
          <li>The delivery addresses you save, with the name and phone number for each.</li>
          <li>The prescriptions you upload, and the patient name you enter with each one.</li>
          <li>Your orders and their payment status, and the medicines in your cart.</li>
          <li>
            What you send us in a bulk-order enquiry: your name, mobile number, email address and
            request.
          </li>
          <li>The session cookie and the IP address we use to keep accounts secure.</li>
        </ul>
        <p>
          If you pay online, your card, UPI and bank details are handled by Razorpay and are not
          stored by Aarvion.
        </p>
      </LegalSection>

      <LegalSection title="Why we use it">
        <ul>
          <li>To sign you in.</li>
          <li>So that a registered pharmacist can check your prescriptions.</li>
          <li>To process and deliver your orders.</li>
          <li>To send you order updates by {sms ? "SMS and email" : "email"}.</li>
          <li>
            To reply to a bulk-order enquiry, usually starting with an email that says we have it.
          </li>
          <li>To prevent abuse of the store, such as repeated sign-in attempts.</li>
          <li>To send you marketing messages, only if you opt in. Marketing is off by default.</li>
        </ul>
      </LegalSection>

      <LegalSection title="Your consent">
        <p>
          When you create an account, you give your consent by ticking a box to agree to the{" "}
          <Link href={ROUTES.legal.terms}>Terms of use</Link> and this Privacy policy, and you
          declare that you are 18 or older. Marketing messages need a separate opt-in.
        </p>
        <p>
          You can switch marketing off at any time in{" "}
          <Link href={ROUTES.account}>your account</Link>. We need your data to process orders, so
          withdrawing your consent for that means closing your account.
        </p>
      </LegalSection>

      <LegalSection title="Who we share it with">
        <ul>
          <li>Aarvion’s pharmacists and staff, to check prescriptions and fulfil orders.</li>
          <li>The courier, who receives the name, address and phone number for delivery.</li>
          <li>Razorpay, if you pay online.</li>
          {google ? <li>Google, if you sign in with Google: it tells us who you are.</li> : null}
          <li>
            {sms ? "MSG91, which delivers our SMS, and " : ""}Resend, which delivers our email.
          </li>
          <li>Vercel, which hosts the store, and MongoDB Atlas, which hosts its database.</li>
          <li>Google, whose Gmail runs our customer care mailbox.</li>
        </ul>
        <p>
          We never sell your personal data. Our {sms ? "SMS and email" : "email"} messages never
          include the contents of a prescription or a diagnosis.
        </p>
      </LegalSection>

      <LegalSection title="Where it is stored and for how long">
        <p>Where your data is stored:</p>
        <ul>
          <li>
            Your account, orders and other records are in a MongoDB Atlas database in Mumbai, India.
          </li>
          <li>
            Prescription files are in private Vercel Blob storage. We choose India as the region
            wherever Vercel offers it.
          </li>
          <li>
            {sms ? "MSG91, " : ""}Resend, Google and, if you pay online, Razorpay hold what they
            need to do their part, under their own policies. Some of them may handle it outside
            India.
          </li>
        </ul>
        <p>
          We delete most personal data within 6 months (180 days). We keep your account for as long
          as you have one, and we keep some records longer because tax and pharmacy law requires it.
          For each kind of data:
        </p>
        <ul>
          {PERSONAL_DATA.filter((e) => e.personal && !e.devOnly && (google || !e.googleOnly)).map(
            (e) => (
              <li key={e.collection}>
                {sms ? e.notice : (e.noticeEmailOnly ?? e.notice)}
                {google && e.withGoogle ? ` ${e.withGoogle}` : ""}
              </li>
            ),
          )}
        </ul>
        <p>Backups of the database can hold deleted data until the backups themselves expire.</p>
      </LegalSection>

      <LegalSection title="How we protect it">
        <ul>
          <li>
            We store each one-time sign-in code only in a scrambled (hashed) form, never as the code
            itself. A code works once, allows at most 5 tries and expires after 5 minutes.
          </li>
          <li>Sign-in sessions are stored only in scrambled (hashed) form too.</li>
          <li>Sign-in is rate-limited.</li>
          <li>
            Prescriptions are stored privately and are visible only to you and Aarvion staff. Their
            contents never appear in our messages or logs.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="Your rights under the Digital Personal Data Protection Act, 2023">
        <p>You have the right to:</p>
        <ul>
          <li>get a summary of the personal data we hold about you and how we use it;</li>
          <li>have your personal data corrected, completed or updated;</li>
          <li>have your personal data erased;</li>
          <li>
            have a complaint about your data addressed (see{" "}
            <Link href={ROUTES.legal.grievance}>Complaints</Link>);
          </li>
          <li>
            nominate another person to exercise these rights for you if you die or become unable to.
          </li>
        </ul>
        <p>You can download your data, or ask us to delete your account, from your account page.</p>
      </LegalSection>

      <LegalSection title="Age">
        <p>Accounts are for people aged 18 or older. You declare your age when you sign up.</p>
      </LegalSection>

      <LegalSection title="Cookies">
        <p>
          We use one essential cookie, which keeps you signed in. We do not use advertising cookies.
        </p>
      </LegalSection>

      <LegalSection title="Changes and contact">
        <p>When this policy changes, we update this page and the date at the top.</p>
        <p>
          To raise a complaint about how we handle your data, see{" "}
          <Link href={ROUTES.legal.grievance}>Complaints</Link>.
        </p>
        <p>You can also reach customer care:</p>
        <CustomerCare />
      </LegalSection>
    </LegalPage>
  );
}
