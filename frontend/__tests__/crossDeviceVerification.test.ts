/**
 * The customer signs up on their iPhone, opens the verification email on ANOTHER device, then comes
 * back to RouteCast on the iPhone. Verification state lives on the server, so the iPhone only has to
 * notice it: by polling while the screen is open, by an immediate check when the app returns to the
 * foreground, or after iOS terminated the app (the poll token was remembered at signup).
 */
jest.mock('expo/virtual/env', () => ({ env: process.env }), { virtual: true });
jest.mock('../app/apiConfig', () => ({ buildUrl: (p: string) => `https://api.test/${p}` }));
jest.mock('@react-native-async-storage/async-storage', () => ({}), { virtual: true });

import {
  PENDING_VERIFICATION_KEY,
  PENDING_VERIFICATION_MAX_AGE_MS,
  clearPendingVerification,
  loadPendingVerification,
  savePendingVerification,
} from '../app/utils/pendingVerification';
import { fetchVerificationStatus, startVerificationPolling, verifiedDestination } from '../app/utils/verificationStatus';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: async (k: string) => data.get(k) ?? null,
    setItem: async (k: string, v: string) => { data.set(k, v); },
    removeItem: async (k: string) => { data.delete(k); },
  } as any;
}

/** A fake backend: `verifiedOnOtherDevice` flips when the customer clicks the email link elsewhere. */
function fakeBackend() {
  const state = { verifiedOnOtherDevice: false, calls: 0 };
  const fetchImpl = (async (url: string) => {
    state.calls += 1;
    expect(url).toContain('/auth/verification-status?poll=');
    return { ok: true, json: async () => ({ verified: state.verifiedOnOtherDevice }) };
  }) as any;
  return { state, fetchImpl };
}

describe('verifying on another device while the iPhone waits on the Check Your Email screen', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('keeps polling, then redirects exactly once to sign-in (verified banner + email) after the other device verifies', async () => {
    const { state, fetchImpl } = fakeBackend();
    const onVerified = jest.fn();
    const stop = startVerificationPolling({
      check: () => fetchVerificationStatus('u1.secret', fetchImpl),
      onVerified,
      intervalMs: 4000,
      maxMs: 30 * 60 * 1000,
    });

    await jest.advanceTimersByTimeAsync(20_000); // user is reading mail on the laptop
    expect(onVerified).not.toHaveBeenCalled();
    expect(state.calls).toBeGreaterThanOrEqual(4);

    state.verifiedOnOtherDevice = true; // customer clicks the link on the other device
    await jest.advanceTimersByTimeAsync(4000);
    expect(onVerified).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(60_000); // no repeat redirects
    expect(onVerified).toHaveBeenCalledTimes(1);
    stop();
    expect(verifiedDestination({ isIos: true, hasSession: false, email: 'a@b.co' })).toBe('/login?verified=1&email=a%40b.co');
  });

  it('a verification finished while iOS had suspended the app is caught by the foreground check, even after polling gave up', async () => {
    const { state, fetchImpl } = fakeBackend();
    const onVerified = jest.fn();
    startVerificationPolling({ check: () => fetchVerificationStatus('u1.secret', fetchImpl), onVerified, intervalMs: 4000, maxMs: 60_000 });
    await jest.advanceTimersByTimeAsync(120_000); // suspended/backgrounded: polling already stopped itself
    const callsAfterGiveUp = state.calls;
    await jest.advanceTimersByTimeAsync(60_000);
    expect(state.calls).toBe(callsAfterGiveUp); // truly stopped

    state.verifiedOnOtherDevice = true;
    // AppState 'active' handler: one immediate check, independent of the polling timer.
    expect(await fetchVerificationStatus('u1.secret', fetchImpl)).toBe(true);
  });

  it('a flaky network while the customer is away never errors out or redirects early', async () => {
    const onVerified = jest.fn();
    let n = 0;
    const flaky = (async () => { n += 1; if (n < 3) throw new Error('offline'); return { ok: true, json: async () => ({ verified: true }) }; }) as any;
    startVerificationPolling({ check: () => fetchVerificationStatus('t', flaky), onVerified, intervalMs: 1000, maxMs: 60_000 });
    await jest.advanceTimersByTimeAsync(1500);
    expect(onVerified).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(3000);
    expect(onVerified).toHaveBeenCalledTimes(1);
  });
});

describe('verifying on another device while RouteCast was terminated by iOS', () => {
  it('remembers the signup poll token so the relaunched app can still detect verification', async () => {
    const storage = memoryStorage();
    await savePendingVerification('a@b.co', 'u1.secret', storage, 1_000);
    expect(await loadPendingVerification(storage, 1_000 + 3 * 60 * 60 * 1000)).toEqual({ email: 'a@b.co', poll: 'u1.secret', savedAt: 1_000 });
  });

  it('forgets it after the 24h token lifetime, when cleared, and when the stored data is corrupt', async () => {
    const storage = memoryStorage();
    await savePendingVerification('a@b.co', 'u1.secret', storage, 1_000);
    expect(await loadPendingVerification(storage, 1_000 + PENDING_VERIFICATION_MAX_AGE_MS + 1)).toBeNull();
    expect(storage.data.has(PENDING_VERIFICATION_KEY)).toBe(false); // purged

    await savePendingVerification('a@b.co', 'u1.secret', storage, 5_000);
    await clearPendingVerification(storage);
    expect(await loadPendingVerification(storage, 5_000)).toBeNull();

    storage.data.set(PENDING_VERIFICATION_KEY, '{not json');
    expect(await loadPendingVerification(storage, 5_000)).toBeNull();
    storage.data.set(PENDING_VERIFICATION_KEY, JSON.stringify({ email: 'x', poll: '', savedAt: 5_000 }));
    expect(await loadPendingVerification(storage, 5_000)).toBeNull();
  });

  it('never stores an empty token and survives a failing storage layer', async () => {
    const storage = memoryStorage();
    await savePendingVerification('a@b.co', '', storage);
    expect(storage.data.size).toBe(0);
    const broken = { getItem: async () => { throw new Error('x'); }, setItem: async () => { throw new Error('x'); }, removeItem: async () => { throw new Error('x'); } } as any;
    await expect(savePendingVerification('a@b.co', 't', broken)).resolves.toBeUndefined();
    await expect(loadPendingVerification(broken)).resolves.toBeNull();
  });

  it('the relaunched app detects the verification with the remembered token', async () => {
    const storage = memoryStorage();
    const { state, fetchImpl } = fakeBackend();
    await savePendingVerification('a@b.co', 'u1.secret', storage);
    state.verifiedOnOtherDevice = true;
    const pending = await loadPendingVerification(storage);
    expect(pending && (await fetchVerificationStatus(pending.poll, fetchImpl))).toBe(true);
  });
});

import * as fs from 'fs';
import * as path from 'path';
import { resumeVerifiedLogin } from '../app/utils/pendingVerification';
import { verifiedLoginRoute } from '../app/utils/verificationStatus';

describe('the customer is REDIRECTED to the Sign In screen (not just shown a banner)', () => {
  const pending = { email: 'driver@example.com', poll: 'u1.secret', savedAt: 1 };

  it('relaunched app: verified elsewhere -> forgets the pending verification and navigates to Sign In with the verified flag and email', async () => {
    const replace = jest.fn();
    const clear = jest.fn().mockResolvedValue(undefined);
    const navigated = await resumeVerifiedLogin({
      load: async () => pending, check: async () => true, clear, replace, loginRoute: verifiedLoginRoute,
    });
    expect(navigated).toBe(true);
    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith('/login?verified=1&email=driver%40example.com');
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it('not verified yet, nothing pending, or screen already gone: never navigates', async () => {
    const replace = jest.fn();
    const base = { clear: async () => {}, replace, loginRoute: verifiedLoginRoute };
    expect(await resumeVerifiedLogin({ ...base, load: async () => pending, check: async () => false })).toBe(false);
    expect(await resumeVerifiedLogin({ ...base, load: async () => null, check: async () => true })).toBe(false);
    expect(await resumeVerifiedLogin({ ...base, load: async () => pending, check: async () => true, isActive: () => false })).toBe(false);
    expect(replace).not.toHaveBeenCalled();
  });

  it('waiting on the Check Your Email screen: the redirect target is the Sign In route on iOS', () => {
    const { verifiedDestination } = require('../app/utils/verificationStatus');
    expect(verifiedDestination({ isIos: true, hasSession: false, email: 'driver@example.com' })).toMatch(/^\/login\?verified=1&email=/);
  });

  it('both screens actually navigate with router.replace to those routes (wiring check)', () => {
    const verifyScreen = fs.readFileSync(path.resolve(__dirname, '../app/verify-email.tsx'), 'utf8');
    expect(verifyScreen).toMatch(/router\.replace\(verifiedDestination\(/);
    expect(verifyScreen).toMatch(/startVerificationPolling\(\{ check: checkVerified, onVerified: goAfterVerified \}\)/);
    const loginScreen = fs.readFileSync(path.resolve(__dirname, '../app/login.tsx'), 'utf8');
    expect(loginScreen).toMatch(/resumeVerifiedLogin\(\{/);
    expect(loginScreen).toMatch(/replace: \(route\) => router\.replace\(route as any\)/);
  });
});
