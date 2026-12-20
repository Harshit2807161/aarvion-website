import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { AdminGate } from "@/components/admin/admin-gate";
import { smsOffered } from "@/server/notifications/sms-config";
import "@/styles/admin.css";

/**
 * The staff admin: no store chrome, never indexed (also `X-Robots-Tag`, see
 * src/config/security-headers.ts, and robots.ts). The root layout supplies <html>, the toast
 * region and the page's one LiveRegion; nothing here adds another.
 *
 * Admin pages render per request, not as a static shell: their CSP carries a nonce that
 * src/proxy.ts makes, and Next stamps a nonce only on a request-time render (a prerendered
 * shell has none, so its scripts would be blocked). `instant = false` keeps the route out of the
 * shell prerender and `connection()` waits for the request. They hold no data: it loads after
 * hydration from /api/admin/**, behind `requireStaff`.
 */
export const metadata: Metadata = {
  title: { template: "%s · Aarvion admin", default: "Aarvion admin" },
  robots: { index: false, follow: false },
};

export const instant = false;

export default async function AdminLayout({ children }: { children: ReactNode }) {
  await connection();
  return (
    <div className="admin-root">
      <AdminGate smsOffered={smsOffered()}>{children}</AdminGate>
    </div>
  );
}
