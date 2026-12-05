const mockPurchases = {
  configure: jest.fn(),
  logIn: jest.fn().mockResolvedValue({}),
  getOfferings: jest.fn(),
  getCustomerInfo: jest.fn(),
  purchasePackage: jest.fn(),
  restorePurchases: jest.fn().mockResolvedValue({}),
  showManageSubscriptions: jest.fn(),
};
jest.mock('react-native-purchases', () => ({ __esModule: true, default: mockPurchases }), { virtual: true });
jest.mock('expo/virtual/env', () => ({ env: process.env }), { virtual: true });
jest.mock('../app/apiConfig', () => ({ buildUrl: (p: string) => `https://api.test/${p}` }));

const load = () => {
  jest.resetModules();
  require('react-native').Platform.OS = 'ios';
  return require('../app/utils/planSwitch');
};

const fetchMock = jest.fn();
const annualPkg = { identifier: 'annual-pkg' };

describe('switchToAnnual (monthly -> annual, RevenueCat/StoreKit)', () => {
  beforeEach(() => {
    process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY = 'appl_test';
    (global as any).fetch = fetchMock;
    mockPurchases.getCustomerInfo.mockResolvedValue({ activeSubscriptions: ['routecast_monthly'] });
    mockPurchases.purchasePackage.mockResolvedValue({ customerInfo: { activeSubscriptions: ['routecast_annual'] } });
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ valid: true }) });
  });
  afterEach(() => {
    delete process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY;
    jest.clearAllMocks();
  });

  it('purchases the annual package through RevenueCat, then asks the backend to re-verify', async () => {
    const { switchToAnnual } = load();
    const out = await switchToAnnual({ userId: 'u1', accessToken: 'tok', annualPackage: annualPkg });
    expect(out).toEqual({ status: 'ok', duplicate: false });
    expect(mockPurchases.purchasePackage).toHaveBeenCalledWith(annualPkg);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.test/subscription/revenuecat/sync');
    expect(mockPurchases.purchasePackage.mock.invocationCallOrder[0]).toBeLessThan(fetchMock.mock.invocationCallOrder[0]);
  });

  it('does not purchase again when the customer already has the annual plan (no duplicate subscription)', async () => {
    mockPurchases.getCustomerInfo.mockResolvedValue({ activeSubscriptions: ['routecast_annual'] });
    const { switchToAnnual } = load();
    expect(await switchToAnnual({ userId: 'u1', accessToken: 'tok', annualPackage: annualPkg })).toEqual({ status: 'already' });
    expect(mockPurchases.purchasePackage).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a cancelled purchase changes nothing and never calls the backend', async () => {
    mockPurchases.purchasePackage.mockRejectedValue({ userCancelled: true });
    const { switchToAnnual } = load();
    expect(await switchToAnnual({ userId: 'u1', accessToken: 'tok', annualPackage: annualPkg })).toEqual({ status: 'cancelled' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a store error is reported, without touching entitlement', async () => {
    mockPurchases.purchasePackage.mockRejectedValue(new Error('Payment not allowed'));
    const { switchToAnnual } = load();
    expect(await switchToAnnual({ userId: 'u1', accessToken: 'tok', annualPackage: annualPkg }))
      .toEqual({ status: 'error', message: 'Payment not allowed' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('flags a duplicate when both plans are active after the switch', async () => {
    mockPurchases.purchasePackage.mockResolvedValue({ customerInfo: { activeSubscriptions: ['routecast_monthly', 'routecast_annual'] } });
    const { switchToAnnual } = load();
    expect(await switchToAnnual({ userId: 'u1', accessToken: 'tok', annualPackage: annualPkg })).toEqual({ status: 'ok', duplicate: true });
  });

  it('reports "pending", not a lost subscription, when verification fails after a successful purchase', async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ detail: 'App Store verification is temporarily unavailable' }) });
    const { switchToAnnual } = load();
    const out = await switchToAnnual({ userId: 'u1', accessToken: 'tok', annualPackage: annualPkg });
    expect(out.status).toBe('pending');
    expect((out as any).message).toMatch(/Restore Purchases/);
  });

  it('continues when the pre-check cannot reach the store (Apple itself blocks double purchase in a group)', async () => {
    mockPurchases.getCustomerInfo.mockRejectedValue(new Error('network'));
    const { switchToAnnual } = load();
    expect((await switchToAnnual({ userId: 'u1', accessToken: 'tok', annualPackage: annualPkg })).status).toBe('ok');
  });
});

describe('RevenueCat helpers used by the Account screen', () => {
  afterEach(() => {
    delete process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY;
    jest.clearAllMocks();
  });

  it('counts only RouteCast App Store plans as active', () => {
    const rc = (() => { jest.resetModules(); require('react-native').Platform.OS = 'ios'; return require('../app/utils/revenuecat'); })();
    expect(rc.activeApplePlans({ activeSubscriptions: ['routecast_monthly', 'other'] })).toEqual(['routecast_monthly']);
    expect(rc.activeApplePlans({})).toEqual([]);
    expect(rc.activeApplePlans(undefined)).toEqual([]);
  });

  it('exposes the numeric store price for the savings calculation', async () => {
    process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY = 'appl_test';
    mockPurchases.getOfferings.mockResolvedValue({ all: { default: { availablePackages: [
      { product: { identifier: 'routecast_monthly', priceString: '$9.99', price: 9.99 } },
      { product: { identifier: 'routecast_annual', priceString: '$59.99', price: 59.99 } },
    ] } } });
    jest.resetModules(); require('react-native').Platform.OS = 'ios';
    const products = await require('../app/utils/revenuecat').loadRevenueCatProducts('u1');
    expect(products.map((p: any) => [p.id, p.displayPrice, p.price])).toEqual([
      ['routecast_monthly', '$9.99', 9.99],
      ['routecast_annual', '$59.99', 59.99],
    ]);
  });

  it('Manage Subscription opens the StoreKit sheet, and falls back to the App Store page', async () => {
    process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY = 'appl_test';
    jest.resetModules(); require('react-native').Platform.OS = 'ios';
    const { Linking } = require('react-native');
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const rc = require('../app/utils/revenuecat');

    mockPurchases.showManageSubscriptions.mockResolvedValueOnce(undefined);
    await rc.openAppleManageSubscriptions('u1');
    expect(mockPurchases.showManageSubscriptions).toHaveBeenCalledTimes(1);
    expect(openURL).not.toHaveBeenCalled();

    mockPurchases.showManageSubscriptions.mockRejectedValueOnce(new Error('unsupported'));
    await rc.openAppleManageSubscriptions('u1');
    expect(openURL).toHaveBeenCalledWith('https://apps.apple.com/account/subscriptions');

    await rc.openAppleManageSubscriptions(null);
    expect(openURL).toHaveBeenCalledTimes(2);
  });
});
