import { getBridgeClearanceDisplayState } from '../app/utils/bridgeClearance';

describe('getBridgeClearanceDisplayState', () => {
  it('shows the alerts list whenever any bridge alerts exist, regardless of check status', () => {
    expect(getBridgeClearanceDisplayState(true, true, true)).toBe('has_alerts');
    expect(getBridgeClearanceDisplayState(true, true, false)).toBe('has_alerts');
  });

  it('shows "not_checked" when bridge alerts were never enabled (Trucker Mode off)', () => {
    expect(getBridgeClearanceDisplayState(false, false, false)).toBe('not_checked');
    expect(getBridgeClearanceDisplayState(false, undefined, undefined)).toBe('not_checked');
  });

  it('REGRESSION (item 61): shows "could_not_verify" -- never "confirmed_clear" -- when Trucker Mode is enabled but the check failed', () => {
    expect(getBridgeClearanceDisplayState(false, true, false)).toBe('could_not_verify');
  });

  it('shows "confirmed_clear" only when enabled AND the check genuinely succeeded with zero bridges found', () => {
    expect(getBridgeClearanceDisplayState(false, true, true)).toBe('confirmed_clear');
  });
});
