/**
 * The one error an SMS or email adapter throws. It carries a fixed code (and the HTTP status, when
 * there was one), never a provider body, a phone, an email or a key, so it is safe to log by name.
 * `retryable` failures are retried with backoff by the sender (N6); `permanent` ones are dead at once.
 * The message is the code, or a fixed reason such as `no_template`.
 */
export class ProviderError extends Error {
  override name = "ProviderError";
  constructor(
    readonly code: "retryable" | "permanent",
    readonly status?: number,
    reason?: string,
  ) {
    super(reason ?? code);
  }
}

/**
 * 408, 429 and 5xx are retryable; every other 4xx is permanent (our request, key or number is
 * wrong, and resending it would fail the same way). Network and timeout errors never reach here:
 * the adapters map them to `retryable` themselves.
 */
export function classifyHttp(status: number): "retryable" | "permanent" {
  return status === 408 || status === 429 || status >= 500 ? "retryable" : "permanent";
}
