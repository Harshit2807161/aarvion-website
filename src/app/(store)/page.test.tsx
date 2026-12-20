import { Children, isValidElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { HeroBanner } from "@/components/home/banner";
import { Faq } from "@/components/home/faq";
import { OrderingSteps } from "@/components/home/ordering-steps";
import { TrustStrip } from "@/components/home/trust-strip";
import Home from "./page";

const offered = vi.hoisted(() => ({ online: false }));
vi.mock("@/server/orders/payments-config", () => ({
  onlinePaymentsOffered: () => offered.online,
}));
vi.mock("@/lib/catalogue/cached", () => ({
  getCachedProducts: async () => [],
  getCachedCategories: async () => [],
}));

describe("the home page", () => {
  it.each([true, false])(
    "every section that names a payment method follows what checkout offers (%s)",
    async (online) => {
      offered.online = online;
      const page = (await Home()) as ReactElement<{ children: React.ReactNode }>;
      const sections = Children.toArray(page.props.children).filter(isValidElement);
      for (const section of [HeroBanner, TrustStrip, OrderingSteps, Faq]) {
        const el = sections.find((s) => s.type === section);
        expect(el?.props).toMatchObject({ onlinePayments: online });
      }
    },
  );
});
