import { notFound } from "next/navigation";

/**
 * Catches every `/admin/<path>` that no page owns (a typed address, a page a later task has not
 * built yet). Without it Next falls through to the root `not-found.tsx`, which wraps itself in the
 * store's header and footer; calling `notFound()` here renders `(admin)/not-found.tsx` inside the
 * admin layout instead (shell and staff gate included, so a signed-out visitor still gets only the
 * sign-in panel), with a real 404 status. Pages that exist win over this route.
 */
export default function AdminMissingPage(): never {
  notFound();
}
