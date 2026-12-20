import { cleanup, render } from "@testing-library/react";
import { type ReactElement, type ReactNode, Suspense, isValidElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountPill } from "@/components/auth/account-pill";
import { ProfileLoader } from "@/components/account/profile-loader";
import { PrivacyLoader } from "@/components/account/privacy-loader";
import { AdminGate } from "@/components/admin/admin-gate";
import { LoginFlow } from "@/components/auth/login-flow";
import { OrderDetail } from "@/components/admin/order-detail";
import { CheckoutPage } from "@/components/checkout/checkout-page";
import { Faq } from "@/components/home/faq";
import { OrderingSteps } from "@/components/home/ordering-steps";
import { findClaims } from "../../tests/helpers/claims";

/**
 * Every page that names SMS or offers a phone code, with SMS on and off (`SMS_PROVIDER=none`): off,
 * no text promises an SMS, and each client component is told so by its page.
 */
const sms = vi.hoisted(() => ({ on: true }));
vi.mock("@/server/notifications/sms-config", () => ({ smsOffered: () => sms.on }));
vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));
// The request-time card is checked by its props below; rendered, it would need a router.
vi.mock("@/components/auth/login-flow", () => ({ LoginFlow: () => null }));
vi.mock("@/lib/catalogue/cached", () => ({
  getCachedProducts: async () => [],
  getCachedCategories: async () => [],
}));

import AdminOrderPage from "./(admin)/admin/orders/[number]/page";
import AdminLayout from "./(admin)/layout";
import CheckoutRoute from "./(checkout)/checkout/page";
import AccountPage from "./(store)/account/page";
import AccountPrivacyPage from "./(store)/account/privacy/page";
import StoreLayout from "./(store)/layout";
import PrescriptionPolicyPage from "./(store)/legal/prescription-policy/page";
import PrivacyPage from "./(store)/legal/privacy/page";
import ShippingPage from "./(store)/legal/shipping/page";
import TermsPage from "./(store)/legal/terms/page";
import LoginPage from "./(store)/login/page";
import Home from "./(store)/page";
import NotFound from "./not-found";

/** The props of the first `type` element in a page's tree, looking inside element props too. */
function propsOf(node: unknown, type: unknown): Record<string, unknown> | null {
  if (Array.isArray(node)) {
    for (const n of node) {
      const hit = propsOf(n, type);
      if (hit) return hit;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const el = node as ReactElement<Record<string, unknown>>;
  if (el.type === type) return el.props;
  return propsOf(Object.values(el.props), type);
}

const wording = (page: ReactNode) => {
  const { container } = render(<>{page}</>);
  const text = container.textContent!.replace(/\s+/g, " ");
  cleanup();
  return text;
};

beforeEach(() => {
  sms.on = true;
});

describe("pages with SMS on and off", () => {
  it.each<[string, () => ReactNode, string, string]>([
    ["terms", TermsPage, "that we send by SMS or email.", "that we send by email."],
    ["shipping", ShippingPage, "tracking number by SMS or email.", "tracking number by email."],
    [
      "prescription policy",
      PrescriptionPolicyPage,
      "We tell you by SMS or email;",
      "We tell you by email;",
    ],
    ["privacy", PrivacyPage, "order updates by SMS and email.", "order updates by email."],
    [
      "privacy, who",
      PrivacyPage,
      "The mobile number or email address you",
      "The email address you",
    ],
    ["privacy, share", PrivacyPage, "MSG91, which delivers our SMS, and Resend", "Resend, which"],
    [
      "privacy, records",
      PrivacyPage,
      "we send you by SMS and email are",
      "we send you by email are",
    ],
    [
      "login", // its list; the request-time card (async) is checked by its props below
      () => <ul>{propsOf(LoginPage(), "ul")!.children as ReactNode}</ul>,
      "one-time code by SMS or email.",
      "one-time code by email.",
    ],
    [
      "questions",
      () => <Faq allRx onlinePayments smsOffered={sms.on} />,
      "by SMS or email;",
      "by email;",
    ],
    [
      "steps",
      () => <OrderingSteps onlinePayments={false} smsOffered={sms.on} />,
      "by SMS or email;",
      "by email;",
    ],
  ])("%s", (_name, page, on, off) => {
    expect(wording(page())).toContain(on);
    sms.on = false;
    const text = wording(page());
    expect(text).toContain(off);
    expect(text).not.toMatch(/\bSMS\b|MSG91|text message/);
    expect(findClaims(text, { allRx: true })).toEqual([]);
  });

  it("every page tells its client components", async () => {
    const order = () => AdminOrderPage({ params: Promise.resolve({ number: "AAR-2612-00001" }) });
    const admin = () => AdminLayout({ children: null });
    const routes: [string, () => unknown, unknown][] = [
      ["home steps", Home, OrderingSteps],
      ["home questions", Home, Faq],
      ["store header", () => StoreLayout({ children: null }), AccountPill],
      ["not found header", NotFound, AccountPill],
      ["checkout", CheckoutRoute, CheckoutPage],
      ["account", AccountPage, ProfileLoader],
      ["account privacy", AccountPrivacyPage, PrivacyLoader],
      ["staff gate", admin, AdminGate],
      ["staff order", order, OrderDetail],
    ];
    // The login card renders per request: its async component is called to get the flow.
    const loginCard = async () => {
      const card = propsOf(LoginPage(), Suspense)!.children as ReactElement;
      return (card.type as () => Promise<ReactNode>)();
    };
    routes.push(["login card", loginCard, LoginFlow]);
    for (const on of [true, false]) {
      sms.on = on;
      for (const [name, page, type] of routes) {
        expect(propsOf(await page(), type), name).toMatchObject({ smsOffered: on });
      }
    }
  });
});
