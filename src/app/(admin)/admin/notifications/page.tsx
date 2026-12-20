import type { Metadata } from "next";
import { NotificationsPanel } from "@/components/admin/notifications-panel";
import { ADMIN_COPY } from "@/components/admin/admin-copy";
import { smsOffered } from "@/server/notifications/sms-config";

export const metadata: Metadata = { title: "Messages" };

/** The dead notifications: customer messages that failed, with Resend. Rows load after hydration, behind the gate. */
export default function AdminNotificationsPage() {
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{ADMIN_COPY.messages.title}</h1>
          <p>{ADMIN_COPY.messages.sub}</p>
        </div>
      </div>
      <NotificationsPanel kind="dead" smsOffered={smsOffered()} />
    </>
  );
}
