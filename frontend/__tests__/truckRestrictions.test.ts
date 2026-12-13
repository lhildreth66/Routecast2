import { getTruckRestrictionsResultMessage } from '../app/utils/truckRestrictions';

describe('getTruckRestrictionsResultMessage', () => {
  it('prioritizes the backend failure message over a generic "no restrictions found" text', () => {
    const msg = getTruckRestrictionsResultMessage([], 'Truck restriction data temporarily unavailable. Please try again shortly.');
    expect(msg).toBe('Truck restriction data temporarily unavailable. Please try again shortly.');
  });

  it('never claims "no restrictions found" (confirmed clear) when the backend reports a failure, even with zero results', () => {
    const msg = getTruckRestrictionsResultMessage([], 'Truck restriction data temporarily unavailable. Please try again shortly.');
    expect(msg).not.toMatch(/no truck restrictions found/i);
  });

  it('shows the generic "no restrictions found" text only for a genuine, confirmed empty result', () => {
    const msg = getTruckRestrictionsResultMessage([], null);
    expect(msg).toBe('No truck restrictions found in this area. Try increasing the search radius.');
  });

  it('shows no message at all when restrictions were actually found', () => {
    const msg = getTruckRestrictionsResultMessage([{ name: 'Test Rd' }], null);
    expect(msg).toBe('');
  });
});
