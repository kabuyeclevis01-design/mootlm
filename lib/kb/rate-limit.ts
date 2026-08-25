// Outbound lookup budget.
//
// A student naming five cases in one submission must not become five requests
// to someone else's donor-funded server. The limits are deliberately mean:
// refusing is cheap (the student gets a deep link instead) and being a bad
// guest is not.

type Bucket = { times: number[] };

const MIN_GAP_MS = 5_000;
const PER_HOUR = 20;
const HOUR_MS = 60 * 60 * 1000;

const buckets = new Map<string, Bucket>();

export type RateVerdict = { ok: true } | { ok: false; reason: string; retryAfterMs: number };

/**
 * Per-origin budget. Not per-session: the point is to protect the origin, and
 * a hundred students sharing an install would otherwise be a hundred budgets.
 */
export function takeToken(origin: string): RateVerdict {
  const now = Date.now();
  const bucket = buckets.get(origin) ?? { times: [] };
  bucket.times = bucket.times.filter((t) => now - t < HOUR_MS);

  const last = bucket.times[bucket.times.length - 1];
  if (last !== undefined && now - last < MIN_GAP_MS) {
    return {
      ok: false,
      reason: "looking things up too quickly",
      retryAfterMs: MIN_GAP_MS - (now - last),
    };
  }
  if (bucket.times.length >= PER_HOUR) {
    const oldest = bucket.times[0];
    return {
      ok: false,
      reason: `hourly lookup limit for ${origin} reached`,
      retryAfterMs: HOUR_MS - (now - oldest),
    };
  }

  bucket.times.push(now);
  buckets.set(origin, bucket);
  return { ok: true };
}

export function __resetRateLimits() {
  buckets.clear();
}
