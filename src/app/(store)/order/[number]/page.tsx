import type { Metadata } from "next";
import { Suspense } from "react";
import { ORDER_COPY } from "@/components/orders/order-copy";
import { OrderDetail } from "@/components/orders/order-detail";

export const metadata: Metadata = { title: ORDER_COPY.title, robots: { index: false } };

/**
 * /order/[number]: a static shell. The order is per-user, so it loads on the client after
 * hydration (`OrderDetail` reads `useParams().number`) behind a leaf Suspense, and the page never
 * reads the session or the order on the server. The band and the sheet belong to `OrderDetail`
 * (the headline depends on the order); the fallback is their static form.
 */
function Loading() {
  return (
    <>
      <section className="band" data-ground="forest">
        <div className="wrap band-in">
          <h1 className="band-title">{ORDER_COPY.title}</h1>
        </div>
      </section>
      <div className="work">
        <div className="work-in">
          <p className="co-loading" aria-busy="true">
            {ORDER_COPY.loading}
          </p>
        </div>
      </div>
    </>
  );
}

export default function OrderRoute() {
  return (
    <main id="main" className="operate">
      <Suspense fallback={<Loading />}>
        <OrderDetail />
      </Suspense>
    </main>
  );
}
