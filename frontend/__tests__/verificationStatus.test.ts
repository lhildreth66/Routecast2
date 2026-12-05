jest.mock('expo/virtual/env', () => ({ env: process.env }), { virtual: true });
jest.mock('../app/apiConfig', () => ({ buildUrl: (p: string) => `https://api.test/${p}` }));

import {
  fetchVerificationStatus,
  startVerificationPolling,
  verifiedLoginRoute,
} from '../app/utils/verificationStatus';

describe('fetchVerificationStatus', () => {
  const respond = (ok: boolean, body: any) => jest.fn().mockResolvedValue({ ok, json: async () => body });

  it('is true only when the backend says verified:true', async () => {
    expect(await fetchVerificationStatus('u1.tok', respond(true, { verified: true }))).toBe(true);
    expect(await fetchVerificationStatus('u1.tok', respond(true, { verified: false }))).toBe(false);
    expect(await fetchVerificationStatus('u1.tok', respond(true, { verified: 'yes' }))).toBe(false);
    expect(await fetchVerificationStatus('u1.tok', respond(true, {}))).toBe(false);
  });

  it('treats HTTP errors and network failures as "not yet" instead of throwing', async () => {
    expect(await fetchVerificationStatus('t', respond(false, { verified: true }))).toBe(false);
    expect(await fetchVerificationStatus('t', jest.fn().mockRejectedValue(new Error('offline')))).toBe(false);
  });

  it('url-encodes the token', async () => {
    const f = respond(true, { verified: false });
    await fetchVerificationStatus('a b&c', f);
    expect(f.mock.calls[0][0]).toBe('https://api.test/auth/verification-status?poll=a%20b%26c');
  });
});

describe('verifiedLoginRoute', () => {
  it('goes to login with the verified banner and the email prefilled', () => {
    expect(verifiedLoginRoute('a+b@x.com')).toBe('/login?verified=1&email=a%2Bb%40x.com');
    expect(verifiedLoginRoute()).toBe('/login?verified=1');
  });
});

describe('startVerificationPolling', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  const flush = async (ms = 0) => { await jest.advanceTimersByTimeAsync(ms); };

  it('checks immediately, keeps checking, and redirects exactly once when verified', async () => {
    const check = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true);
    const onVerified = jest.fn();
    startVerificationPolling({ check, onVerified, intervalMs: 1000, maxMs: 60000 });
    await flush(0);
    expect(check).toHaveBeenCalledTimes(1);
    expect(onVerified).not.toHaveBeenCalled();
    await flush(1000);
    await flush(1000);
    expect(onVerified).toHaveBeenCalledTimes(1);
    await flush(10000);
    expect(check).toHaveBeenCalledTimes(3); // stopped after success
    expect(onVerified).toHaveBeenCalledTimes(1);
  });

  it('stops when the screen unmounts, even mid-flight', async () => {
    let resolveCheck: (v: boolean) => void = () => {};
    const check = jest.fn(() => new Promise<boolean>((r) => { resolveCheck = r; }));
    const onVerified = jest.fn();
    const stop = startVerificationPolling({ check, onVerified, intervalMs: 1000 });
    stop();
    resolveCheck(true);
    await flush(5000);
    expect(onVerified).not.toHaveBeenCalled();
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('never overlaps checks and gives up after maxMs', async () => {
    const check = jest.fn().mockResolvedValue(false);
    startVerificationPolling({ check, onVerified: jest.fn(), intervalMs: 1000, maxMs: 3500 });
    await flush(10000);
    expect(check.mock.calls.length).toBeLessThanOrEqual(5);
    const calls = check.mock.calls.length;
    await flush(10000);
    expect(check).toHaveBeenCalledTimes(calls);
  });
});


import { verifiedDestination } from '../app/utils/verificationStatus';

describe('verifiedDestination', () => {
  it('goes home when a session already exists, on both platforms', () => {
    expect(verifiedDestination({ isIos: true, hasSession: true })).toBe('/');
    expect(verifiedDestination({ isIos: false, hasSession: true })).toBe('/');
  });

  it('iOS without a session signs in first, carrying the verified banner and email', () => {
    expect(verifiedDestination({ isIos: true, hasSession: false, email: 'a@b.co' })).toBe('/login?verified=1&email=a%40b.co');
  });

  it('Android without a session goes to the subscription screen, matching the emailed deep link', () => {
    expect(verifiedDestination({ isIos: false, hasSession: false, email: 'a@b.co' })).toBe('/subscription');
  });
});
