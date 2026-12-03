import { createAdminClient } from '@/lib/supabase/admin';
import type { NextRequest } from 'next/server';

/**
 * Fixed-window rate limiter backed by Postgres (the `rl_hit` SECURITY DEFINER
 * function + `rate_limits` table — see supabase/migrations/005_rate_limiting.sql).
 *
 * Shared state lives in the database, so the limit holds across all serverless
 * instances rather than resetting per cold start. The limiter FAILS OPEN: if the
 * database is unreachable the request is allowed, because a limiter outage must
 * never take the site down. That means a determined attacker who can break the
 * RPC can bypass the limit — an acceptable trade-off at this project's scale.
 */

/** Best-effort client IP from Vercel's forwarding headers. */
export function clientIp(req: NextRequest): string {
  const xff = req.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return req.headers.get('x-real-ip')?.trim() || 'unknown';
}

/**
 * Returns true if the caller is allowed, false if they are over the limit.
 * `key` is a short route label (e.g. "journey"); the IP is appended internally.
 */
export async function rateLimit(
  req: NextRequest,
  key: string,
  max: number,
  windowSeconds: number
): Promise<boolean> {
  const bucket = `${key}:${clientIp(req)}`;
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.rpc('rl_hit', {
      p_bucket: bucket,
      p_max: max,
      p_window_seconds: windowSeconds,
    });
    if (error) {
      console.error('[rate-limit] rl_hit error, failing open:', error.message);
      return true; // fail open
    }
    return data === true;
  } catch (e) {
    console.error('[rate-limit] rl_hit threw, failing open:', e);
    return true; // fail open
  }
}
