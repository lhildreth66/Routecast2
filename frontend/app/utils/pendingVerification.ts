/**
 * Remembers an unfinished email verification (email + the signup poll token) so the app can still
 * notice that the account was verified on ANOTHER device after it was backgrounded, suspended or
 * relaunched by iOS. The poll token can only ever reveal a boolean; it never logs anyone in.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

export const PENDING_VERIFICATION_KEY = 'routecast_pending_email_verification';
/** Matches the backend VERIFICATION_POLL_HOURS: the token is useless after this. */
export const PENDING_VERIFICATION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface PendingVerification {
  email: string;
  poll: string;
  savedAt: number;
}

type Storage = Pick<typeof AsyncStorage, 'getItem' | 'setItem' | 'removeItem'>;

export async function savePendingVerification(
  email: string,
  poll: string,
  storage: Storage = AsyncStorage,
  now: number = Date.now(),
): Promise<void> {
  if (!poll) return;
  try {
    await storage.setItem(PENDING_VERIFICATION_KEY, JSON.stringify({ email, poll, savedAt: now } satisfies PendingVerification));
  } catch {
    // Persistence is a convenience; the in-memory flow still works without it.
  }
}

export async function clearPendingVerification(storage: Storage = AsyncStorage): Promise<void> {
  try {
    await storage.removeItem(PENDING_VERIFICATION_KEY);
  } catch {
    // ignore
  }
}

/** The stored verification if it is still within its 24h lifetime; expired or corrupt data is purged. */
export async function loadPendingVerification(
  storage: Storage = AsyncStorage,
  now: number = Date.now(),
): Promise<PendingVerification | null> {
  try {
    const raw = await storage.getItem(PENDING_VERIFICATION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingVerification>;
    const valid =
      typeof parsed?.poll === 'string' && parsed.poll.length > 0 &&
      typeof parsed?.email === 'string' &&
      typeof parsed?.savedAt === 'number' && now - parsed.savedAt < PENDING_VERIFICATION_MAX_AGE_MS && parsed.savedAt <= now + 60_000;
    if (!valid) {
      await clearPendingVerification(storage);
      return null;
    }
    return parsed as PendingVerification;
  } catch {
    await clearPendingVerification(storage);
    return null;
  }
}

export interface ResumeVerifiedLoginDeps {
  load: () => Promise<PendingVerification | null>;
  /** True when the backend reports the account behind this poll token as verified. */
  check: (poll: string) => Promise<boolean>;
  clear: () => Promise<void>;
  /** Navigates (router.replace) to the given route. */
  replace: (route: string) => void;
  /** Builds the Sign In route for a verified account, e.g. /login?verified=1&email=... */
  loginRoute: (email: string) => string;
  /** Returns false once the screen has gone away, so a late answer never navigates. */
  isActive?: () => boolean;
}

/**
 * Called when the app (re)opens on the Sign In screen: if an email verification was pending and the
 * account has since been verified on another device, forget it and send the customer to the Sign In
 * screen for that account (banner + email prefilled). Resolves true only when it navigated.
 */
export async function resumeVerifiedLogin(deps: ResumeVerifiedLoginDeps): Promise<boolean> {
  const pending = await deps.load();
  if (!pending) return false;
  if (!(await deps.check(pending.poll))) return false;
  if (deps.isActive && !deps.isActive()) return false;
  await deps.clear();
  deps.replace(deps.loginRoute(pending.email));
  return true;
}
