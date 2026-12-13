import { formatIstDay, istDayOf } from "@/components/rx/rx-page-copy";

const IST_OFFSET_MS = 330 * 60_000;

/** An ISO instant as the store words an order time, in IST: "16 Nov 2026, 10:42 am". */
export function formatIstStamp(iso: string): string {
  const d = new Date(Date.parse(iso) + IST_OFFSET_MS);
  const h = d.getUTCHours();
  const minutes = String(d.getUTCMinutes()).padStart(2, "0");
  return `${formatIstDay(istDayOf(iso))}, ${h % 12 || 12}:${minutes} ${h < 12 ? "am" : "pm"}`;
}

/** An ISO instant's IST day: "16 Nov 2026". */
export const formatIstDate = (iso: string): string => formatIstDay(istDayOf(iso));
