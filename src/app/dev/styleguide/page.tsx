import type { Metadata } from "next";
import { connection } from "next/server";
import { RxBadge, StatusTag, type StatusTone } from "@/components/base/badge";
import { Button, ButtonLink, type ButtonSize, type ButtonVariant } from "@/components/base/button";
import { ICON_NAMES, Icon } from "@/components/base/icon";
import { PriceInline, StampPrice } from "@/components/base/stamp-price";
import { Pocket } from "@/components/catalogue/pocket";
import { ProductFacts } from "@/components/product/product-facts";
import { VariantSwitcher } from "@/components/product/variant-switcher";
import { getCachedProducts } from "@/lib/catalogue/cached";
import { FormsDemo } from "./forms-demo";
import { OtpDemo } from "./otp-demo";
import { OverlayDemo } from "./overlay-demo";
import { ToastDemo } from "./toast-demo";
import type { PublicProduct } from "@/server/catalogue/queries";
import { requireDevRoute } from "@/server/dev-only";
import { log } from "@/server/log";

export const metadata: Metadata = { title: "Styleguide (dev)", robots: { index: false } };

// `instant = false` is the documented Next 16 opt-out for Cache Components' instant-navigation
// check: connection() must run before the guard, so this page blocks instead of prerendering.
// The real 404 status for production comes from src/proxy.ts; requireDevRoute() is the backstop.
export const instant = false;

const VARIANTS: ButtonVariant[] = [
  "sand",
  "forest",
  "quiet",
  "ghost",
  "danger",
  "danger-quiet",
  "link",
];
const SIZES: ButtonSize[] = ["sm", "md", "lg"];
const TONES: StatusTone[] = ["ok", "wait", "hold", "bad", "off", "done"];
const MRPS = [40700, 20900, 117900];

function ButtonGrid() {
  return (
    <div className="flex flex-col gap-3">
      {VARIANTS.map((variant) => (
        <div className="flex flex-wrap items-center gap-3" key={variant}>
          <code>{variant}</code>
          {SIZES.map((size) => (
            <Button key={size} variant={variant} size={size} icon="plus">
              {size}
            </Button>
          ))}
          <Button variant={variant} disabled>
            Disabled
          </Button>
          <Button variant={variant} busy="Sending code…">
            Send
          </Button>
          <ButtonLink variant={variant} href="/dev/styleguide">
            Link
          </ButtonLink>
        </div>
      ))}
    </div>
  );
}

/** The seeded catalogue, or null when it cannot be read, so the rest of the page still renders. */
async function catalogueOrNull(): Promise<PublicProduct[] | null> {
  try {
    return await getCachedProducts();
  } catch (error) {
    // The error name only (AGENTS.md: logs record error names), so a real bug is not hidden.
    log.error("styleguide: catalogue read failed:", error);
    return null;
  }
}

/** Dev-only page: every base component on one screen, for visual review. 404s when mocks are forbidden. */
export default async function StyleguidePage() {
  await connection();
  requireDevRoute();
  const products = await catalogueOrNull();
  const sacuwin = products?.find((p) => p.slug === "sacuwin-100");
  const hyloage = products?.find((p) => p.slug === "hyloage");
  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-10 p-6">
      <h1 className="h-section">Styleguide</h1>

      <section aria-labelledby="sg-buttons">
        <h2 className="mb-4 text-lg font-semibold" id="sg-buttons">
          Buttons on white
        </h2>
        <ButtonGrid />
      </section>

      <section
        aria-labelledby="sg-buttons-forest"
        data-ground="forest"
        className="rounded-[16px] bg-forest-800 p-6 text-white"
      >
        <h2 className="mb-4 text-lg font-semibold" id="sg-buttons-forest">
          Buttons on forest
        </h2>
        <ButtonGrid />
      </section>

      <section aria-labelledby="sg-rx">
        <h2 className="mb-4 text-lg font-semibold" id="sg-rx">
          Rx badge
        </h2>
        <p>
          Crocin <RxBadge /> <RxBadge size="lg" />
        </p>
      </section>

      <section aria-labelledby="sg-tags">
        <h2 className="mb-4 text-lg font-semibold" id="sg-tags">
          Status tags
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          {TONES.map((tone) => (
            <StatusTag key={tone} tone={tone}>
              {tone}
            </StatusTag>
          ))}
        </div>
      </section>

      <section aria-labelledby="sg-stamp">
        <h2 className="mb-4 text-lg font-semibold" id="sg-stamp">
          Stamp price
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          {MRPS.map((mrp) => (
            <StampPrice key={mrp} mrpPaise={mrp} packLabel="Strip of 10 tablets" />
          ))}
        </div>
        <h3 className="mt-6 mb-3 font-semibold">Inline price</h3>
        <div className="flex flex-wrap items-center gap-3">
          {MRPS.map((mrp) => (
            <PriceInline key={mrp} mrpPaise={mrp} packLabel="Strip of 10 tablets" />
          ))}
        </div>
      </section>

      <section aria-labelledby="sg-facts" id="styleguide-facts">
        <h2 className="mb-4 text-lg font-semibold" id="sg-facts">
          Product facts and strengths
        </h2>
        {sacuwin && hyloage ? (
          <div className="grid gap-8 md:grid-cols-2">
            <div className="grid content-start gap-4">
              <VariantSwitcher
                family={products!.filter((p) => p.familySlug === sacuwin.familySlug)}
                current={sacuwin}
              />
              <ProductFacts product={sacuwin} />
            </div>
            <div className="grid content-start gap-4">
              <p>Manufacturer not yet confirmed (shows &ldquo;To be added&rdquo;):</p>
              <ProductFacts product={hyloage} />
            </div>
          </div>
        ) : (
          <p>Needs the seeded catalogue.</p>
        )}
      </section>

      <section aria-labelledby="sg-pockets" id="styleguide-pockets">
        <h2 className="mb-4 text-lg font-semibold" id="sg-pockets">
          Foil pockets
        </h2>
        <p className="mb-4">
          Every listed product from the cached catalogue, in shelf order, on print-field foil, at
          the rail widths (248px; 45vw, at least 164px, on phones). The slits between pockets and
          the smaller phone dome are rail rules, not shown here. Images are lazy unless{" "}
          <code>priority</code> marks the page&rsquo;s LCP candidate.
        </p>
        {products && products.length > 0 ? (
          <ul className="grid w-fit grid-cols-[repeat(3,248px)] rounded-strip px-[10px] pt-[2px] pb-[4px] shadow-md [background:var(--foil-print)] max-[719px]:-mx-6 max-[719px]:w-auto max-[719px]:grid-cols-[repeat(2,max(164px,45vw))] max-[719px]:justify-center max-[719px]:rounded-none">
            {products.map((product) => (
              <Pocket key={product.slug} product={product} />
            ))}
          </ul>
        ) : (
          <p>
            {products
              ? "No products in the catalogue"
              : "The catalogue could not be read (see the server log)"}
            : run <code>pnpm db:up && pnpm db:indexes && pnpm seed</code>.
          </p>
        )}
      </section>

      <section aria-labelledby="sg-forms-title" id="styleguide-forms">
        <h2 className="mb-4 text-lg font-semibold" id="sg-forms-title">
          Form fields
        </h2>
        <FormsDemo />
      </section>

      <section aria-labelledby="sg-otp" id="styleguide-otp">
        <h2 className="mb-4 text-lg font-semibold" id="sg-otp">
          OTP field
        </h2>
        <OtpDemo />
      </section>

      <section aria-labelledby="sg-toast">
        <h2 className="mb-4 text-lg font-semibold" id="sg-toast">
          Toast
        </h2>
        <ToastDemo />
      </section>

      <section aria-labelledby="sg-overlay">
        <h2 className="mb-4 text-lg font-semibold" id="sg-overlay">
          Dialog and side sheet
        </h2>
        <p className="mb-4">
          A centred dialog and a right-hand drawer; below 640px both are a bottom sheet you drag
          down by its head. Open one on load with <code>?overlay=dialog</code> or{" "}
          <code>?overlay=side</code>.
        </p>
        <OverlayDemo />
      </section>

      <section aria-labelledby="sg-icons">
        <h2 className="mb-4 text-lg font-semibold" id="sg-icons">
          Icons
        </h2>
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(110px,1fr))] gap-4">
          {ICON_NAMES.map((name) => (
            <li key={name} className="flex flex-col items-center gap-1 text-xs">
              <Icon name={name} size={28} />
              <code>{name}</code>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
