export const MAX_RELAY_REQUEST_BYTES = 64 * 1024;
export const RELAY_RATE_WINDOW_MS = 60_000;

export function isRelayPayloadWithinLimit(raw: string, maxBytes = MAX_RELAY_REQUEST_BYTES): boolean {
  return new TextEncoder().encode(raw).byteLength <= maxBytes;
}

export class SlidingWindowRateLimiter {
  private readonly requests = new Map<string, number[]>();

  take(key: string, limit: number, now = Date.now()): boolean {
    const recent = (this.requests.get(key) ?? []).filter((time) => now - time < RELAY_RATE_WINDOW_MS);
    if (recent.length >= limit) {
      this.requests.set(key, recent);
      return false;
    }
    recent.push(now);
    this.requests.set(key, recent);
    return true;
  }
}
