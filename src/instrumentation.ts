/**
 * Next calls `register()` once per server instance, before it serves a request. On the Node
 * runtime it runs the production gate (src/server/production-gate.ts): with `VERCEL_ENV=production`
 * and an unsafe or incomplete configuration it throws a `ProductionGateError` naming the keys (never
 * a value), so the deploy refuses to serve instead of running on mocks, test keys or the wrong
 * database. Outside production the gate returns at once. The edge runtime never imports it.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { assertProductionReady } = await import("./server/production-gate.ts");
  assertProductionReady();
}
