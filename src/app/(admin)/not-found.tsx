import type { Metadata } from "next";
import Link from "next/link";
import { ADMIN_COPY } from "@/components/admin/admin-copy";

export const metadata: Metadata = { title: ADMIN_COPY.notFound.title };

/**
 * The 404 of the staff admin, rendered inside `AdminShell` (it sits under the `(admin)` layout),
 * so staff keep the rail and the sign-out button. The page supplies content only: the shell has
 * the `main#main`.
 */
export default function AdminNotFound() {
  return (
    <div className="page-head">
      <div>
        <h1>{ADMIN_COPY.notFound.title}</h1>
        <p>{ADMIN_COPY.notFound.body}</p>
        <p>
          <Link href="/admin">{ADMIN_COPY.notFound.back}</Link>
        </p>
      </div>
    </div>
  );
}
