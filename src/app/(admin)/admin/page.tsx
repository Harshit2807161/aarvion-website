import type { Metadata } from "next";

export const metadata: Metadata = { title: "Dashboard" };

/** The dashboard's frame; D15 fills in the counts. The shell supplies `main#main`. */
export default function AdminDashboardPage() {
  return (
    <div className="page-head">
      <div>
        <h1>Dashboard</h1>
        <p>What needs doing now.</p>
      </div>
    </div>
  );
}
