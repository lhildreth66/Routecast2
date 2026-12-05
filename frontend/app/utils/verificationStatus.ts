/**
 * Detects a completed email verification while the user waits on the
 * "Check Your Email" screen, so they do not have to find their way back by hand.
 *
 * Signup returns no session, so the screen asks the backend (with the opaque
 * poll token issued at signup) whether the account has been verified. The
 * answer is only ever a boolean.
 */
import { buildUrl } from '../apiConfig';

export const VERIFICATION_POLL_INTERVAL_MS = 4000;
export const VERIFICATION_POLL_MAX_MS = 30 * 60 * 1000;

/** Resolves true once the account is verified; false when unverified or the check failed. */
export async function fetchVerificationStatus(
  pollToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const response = await fetchImpl(`${buildUrl('auth/verification-status')}?poll=${encodeURIComponent(pollToken)}`, {
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (!response.ok) return false;
    const body = await response.json().catch(() => ({}));
    return body?.verified === true;
  } catch {
    return false; // offline or backend blip: keep waiting, never surface an error
  }
}

/** Where a verified user goes next: sign in, with the verified banner and their email prefilled. */
export function verifiedLoginRoute(email?: string): string {
  const query = ['verified=1'];
  if (email) query.push(`email=${encodeURIComponent(email)}`);
  return `/login?${query.join('&')}`;
}

/**
 * Where to go once the account is verified (detected by polling or the manual button).
 *  - signed in: the app home
 *  - iOS, no session: sign in first (purchases are bound to the account) with the verified banner
 *  - Android, no session: the subscription screen, exactly as the emailed deep link does
 */
export function verifiedDestination({ isIos, hasSession, email }: { isIos: boolean; hasSession: boolean; email?: string }): string {
  if (hasSession) return '/';
  return isIos ? verifiedLoginRoute(email) : '/subscription';
}

export interface PollingOptions {
  check: () => Promise<boolean>;
  onVerified: () => void;
  intervalMs?: number;
  maxMs?: number;
}

/**
 * Check immediately, then on an interval, until verified or `maxMs` elapses.
 * Checks never overlap, and nothing fires after the returned stop function runs.
 */
export function startVerificationPolling({
  check,
  onVerified,
  intervalMs = VERIFICATION_POLL_INTERVAL_MS,
  maxMs = VERIFICATION_POLL_MAX_MS,
}: PollingOptions): () => void {
  let stopped = false;
  let inFlight = false;
  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const stop = () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };

  const tick = async () => {
    if (stopped || inFlight) return;
    inFlight = true;
    let verified = false;
    try {
      verified = await check();
    } finally {
      inFlight = false;
    }
    if (stopped) return;
    if (verified) {
      stop();
      onVerified();
      return;
    }
    if (Date.now() - startedAt >= maxMs) {
      stop();
      return;
    }
    timer = setTimeout(tick, intervalMs);
  };

  tick();
  return stop;
}
