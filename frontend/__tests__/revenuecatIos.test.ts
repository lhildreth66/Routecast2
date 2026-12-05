const mockPurchases = {
  configure: jest.fn(),
  logIn: jest.fn().mockResolvedValue({}),
  getOfferings: jest.fn(),
  purchasePackage: jest.fn().mockResolvedValue({}),
  restorePurchases: jest.fn().mockResolvedValue({}),
};
jest.mock('react-native-purchases', () => ({ __esModule: true, default: mockPurchases }), { virtual: true });
jest.mock('expo/virtual/env', () => ({ env: process.env }), { virtual: true });
jest.mock('../app/apiConfig', () => ({ buildUrl: (p: string) => `https://api.test/${p}` }));

const load = (os: string = 'ios') => {
  jest.resetModules();
  require('react-native').Platform.OS = os;
  return require('../app/utils/revenuecat');
};

describe('RevenueCat iOS wrapper', () => {
  afterEach(() => {
    delete process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY;
    jest.clearAllMocks();
  });

  it('is enabled only on iOS with a public SDK key (Android never uses it)', () => {
    expect(load().isRevenueCatIosEnabled()).toBe(false);
    process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY = 'appl_test';
    expect(load().isRevenueCatIosEnabled()).toBe(true);
    expect(load('android').isRevenueCatIosEnabled()).toBe(false);
  });

  it('routes all iOS billing through RevenueCat and refuses to start without a valid SDK key', async () => {
    expect(load().usesRevenueCatBilling()).toBe(true);
    expect(load('android').usesRevenueCatBilling()).toBe(false);
    for (const key of [undefined, '', 'test_abc']) {
      if (key === undefined) delete process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY;
      else process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY = key;
      await expect(load().loadRevenueCatProducts('user-1')).rejects.toThrow('not configured');
    }
    expect(mockPurchases.configure).not.toHaveBeenCalled();
  });

  it('configures with the account id, then logs in on user change, and maps the default offering', async () => {
    process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY = 'appl_test';
    mockPurchases.getOfferings.mockResolvedValue({
      all: {
        default: {
          availablePackages: [
            { product: { identifier: 'routecast_monthly', priceString: '$9.99', title: 'M' } },
            { product: { identifier: 'other', priceString: '$1' } },
            { product: { identifier: 'routecast_annual', priceString: '$59.99', title: 'A' } },
          ],
        },
      },
    });
    const rc = load();
    const products = await rc.loadRevenueCatProducts('user-1');
    expect(mockPurchases.configure).toHaveBeenCalledWith({ apiKey: 'appl_test', appUserID: 'user-1' });
    expect(products.map((p: any) => [p.id, p.displayPrice])).toEqual([
      ['routecast_monthly', '$9.99'],
      ['routecast_annual', '$59.99'],
    ]);
    await rc.restoreRevenueCatPurchases('user-2');
    expect(mockPurchases.logIn).toHaveBeenCalledWith('user-2');
  });

  it('sync helper requires an active entitlement from the backend', async () => {
    const rc = load();
    const fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ valid: true }) });
    await expect(rc.syncRevenueCatWithBackend('tok')).resolves.toBeUndefined();
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.test/subscription/revenuecat/sync');
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer tok');

    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ valid: false, message: 'not active' }) });
    await expect(rc.syncRevenueCatWithBackend('tok')).rejects.toThrow('not active');
    fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({ detail: 'down' }) });
    await expect(rc.syncRevenueCatWithBackend('tok')).rejects.toThrow('down');
  });
});
