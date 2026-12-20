import { FilmRoot } from "@/components/film/film-root";
import { HeroBanner } from "@/components/home/banner";
import { CategoryBento } from "@/components/home/category-bento";
import { Close } from "@/components/home/close";
import { Faq } from "@/components/home/faq";
import { OrderingSteps } from "@/components/home/ordering-steps";
import { Rails } from "@/components/home/rails";
import { QuickActions } from "@/components/home/quick-actions";
import { TrustStrip } from "@/components/home/trust-strip";
import { getCachedCategories, getCachedProducts } from "@/lib/catalogue/cached";
import { homeModel } from "@/lib/catalogue/home-model";
import { smsOffered } from "@/server/notifications/sms-config";
import { onlinePaymentsOffered } from "@/server/orders/payments-config";

/**
 * The store home (v2 prototype index.html), in the prototype's order: banner, quick actions,
 * trust strip, shop by category, the product rails, how ordering works, the questions and the
 * closing act. `.home` is the one root rule that sets the home's 1280px content width and
 * section rhythm (src/styles/quick-trust.css). `FilmRoot` is `main#home` and runs the scroll film.
 */
export default async function Home() {
  const [products, categories] = await Promise.all([getCachedProducts(), getCachedCategories()]);
  const model = homeModel(products, categories);
  const onlinePayments = onlinePaymentsOffered(); // what checkout offers, as the footer and the cart say
  const sms = smsOffered();
  return (
    <FilmRoot>
      <h1 className="sr-only">Aarvion Pharmaceuticals: buy Aarvion medicines online</h1>
      <HeroBanner onlinePayments={onlinePayments} />
      <QuickActions />
      <TrustStrip onlinePayments={onlinePayments} />
      <CategoryBento model={model} />
      <Rails model={model} />
      <OrderingSteps onlinePayments={onlinePayments} smsOffered={sms} />
      <Faq allRx={model.allRx} onlinePayments={onlinePayments} smsOffered={sms} />
      <Close />
    </FilmRoot>
  );
}
