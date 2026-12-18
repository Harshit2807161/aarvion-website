/** Date wording shared by the admin lists. Pure: no React. */

/** "12 Dec, 2:25 pm" in India time, the prototype's short date. */
export function formatWhen(iso: string): string {
  const d = new Date(iso);
  const part = (o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-IN", { ...o, timeZone: "Asia/Kolkata" }).format(d);
  return `${part({ day: "numeric", month: "short" })}, ${part({ hour: "numeric", minute: "2-digit", hour12: true })}`;
}
