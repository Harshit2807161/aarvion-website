import { Icon } from "@/components/base/icon";
import { FaqHashOpen } from "./faq-hash-open";

/**
 * "Questions": the home FAQ (spec C3), the questions of design/prototype/src/index.src.html
 * (lines 238-268) in native `<details>`/`<summary>`: no live region. The prototype's sixth, on
 * Win2Age packs, was removed on 2026-12-19: no product photo shows one. The section id
 * `questions` and the item id `faq-returns` are link targets (ROUTES.questions, the footer and the
 * policy pages); do not rename them. `FaqHashOpen` (the only
 * script here) opens the item a hash points at. Styles are in
 * src/styles/faq-close.css.
 *
 * Copy that depends on what is true today is gated, never claimed:
 * - [C25] the first answer says every medicine is a prescription medicine only when the live
 *   catalogue is all Rx (`allRx`, from `homeModel`); otherwise "Medicines marked Rx need one."
 * - payment: online payment is named only when checkout offers it (`onlinePaymentsOffered()`, from the page), and the
 *   rejected-prescription answer promises a refund only then (before that nothing is paid up front);
 * - SMS is named only while it is on (`smsOffered()`, from the page).
 */
export function Faq({
  allRx,
  onlinePayments,
  smsOffered = true,
}: {
  allRx: boolean;
  onlinePayments: boolean;
  smsOffered?: boolean;
}) {
  const by = smsOffered ? "SMS or email" : "email";
  const items: { id?: string; q: string; a: string }[] = [
    {
      q: "Do I need a prescription?",
      a: `${allRx ? "Yes. Every medicine here is a prescription medicine." : "Medicines marked Rx need one."} Upload a photo or PDF of a valid prescription, and a pharmacist checks it before your order is packed.`,
    },
    {
      q: "Can I reuse a prescription I uploaded before?",
      a: "Yes, as long as it is still valid. Pick it at checkout instead of uploading it again.",
    },
    {
      q: "How can I pay?",
      a: onlinePayments
        ? "Online through Razorpay, or cash on delivery for orders up to ₹5,000."
        : "Cash on delivery, for orders up to ₹5,000.",
    },
    {
      q: "What happens if my prescription is rejected?",
      a: onlinePayments
        ? `If the pharmacist can’t approve the prescription, we cancel the order and refund your payment if you paid online. We tell you by ${by}; the order page says why.`
        : `If the pharmacist can’t approve the prescription, we cancel the order. We tell you by ${by}; the order page says why.`,
    },
    {
      id: "faq-returns",
      q: "Can I cancel or return an order?",
      a: "You can cancel any time before the order is packed. Medicines can be returned only if they arrive damaged, wrong or expired.",
    },
  ];
  return (
    <section className="faq" id="questions" aria-labelledby="faq-title">
      <div className="wrap faq-grid">
        <h2 className="h-section" id="faq-title">
          Questions
        </h2>
        <div className="faq-list">
          {items.map((item) => (
            <details key={item.q} id={item.id}>
              <summary>
                {item.q}
                <Icon name="chev" size={22} />
              </summary>
              <p>{item.a}</p>
            </details>
          ))}
        </div>
      </div>
      <FaqHashOpen />
    </section>
  );
}
