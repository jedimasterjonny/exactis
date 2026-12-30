import { vi } from "vitest";

declare global {
  var _exactisVitestDomMocks: Map<string, Record<string, unknown>> | undefined;
}

const cache: Map<
  string,
  Record<string, unknown>
> = (globalThis._exactisVitestDomMocks ??= new Map<
  string,
  Record<string, unknown>
>());

function cachedMock(id: string, create: () => Record<string, unknown>): void {
  const existing = cache.get(id);
  const exports = existing ?? create();
  if (existing === undefined) {
    cache.set(id, exports);
  }
  vi.doMock(id, () => exports);
}

function cachedSpy(id: string): void {
  vi.doMock(id, async (importOriginal) => {
    const existing = cache.get(id);
    if (existing !== undefined) {
      return existing;
    }
    const original = await importOriginal<Record<string, unknown>>();
    const spied = vi.mockObject(original, { spy: true });
    cache.set(id, spied);
    return spied;
  });
}

// Under isolate: false, Vitest resets its mock registry between files while
// keeping previously evaluated importers cached. Re-registering cached mock
// and spy objects on every file guarantees identical export identities across
// the worker while restoreMocks restores every spy to its real implementation
// after each test.
cachedMock("server-only", () => ({}));
cachedMock("next/navigation", () => ({
  redirect: vi.fn(),
  usePathname: vi.fn(),
  useRouter: vi.fn(),
  useSearchParams: vi.fn(),
}));

cachedMock("@/actions/accounts", () => ({
  closeBalances: vi.fn(),
  placeAccountsInOrder: vi.fn(),
  removeAccount: vi.fn(),
  saveAccount: vi.fn(),
  saveCar: vi.fn(),
  saveHouse: vi.fn(),
}));
cachedMock("@/actions/auth", () => ({ signIn: vi.fn(), signOut: vi.fn() }));
cachedMock("@/actions/children", () => ({
  removeChild: vi.fn(),
  saveChild: vi.fn(),
}));
cachedMock("@/actions/cma", () => ({ pullCma: vi.fn() }));
cachedMock("@/actions/house-prices", () => ({ pullHousePrices: vi.fn() }));
cachedMock("@/actions/household", () => ({ importHousehold: vi.fn() }));
cachedMock("@/actions/inflation", () => ({ pullCurve: vi.fn() }));
cachedMock("@/actions/lifestrategy", () => ({
  retargetFromLifeStrategy: vi.fn(),
}));
cachedMock("@/actions/milestones", () => ({
  removeMilestone: vi.fn(),
  saveMilestone: vi.fn(),
  saveRetirement: vi.fn(),
}));
cachedMock("@/actions/owners", () => ({
  removeOwner: vi.fn(),
  saveOwner: vi.fn(),
  saveQualifyingYears: vi.fn(),
}));
cachedMock("@/actions/plan", () => ({
  removeAnchor: vi.fn(),
  saveAges: vi.fn(),
  saveAllocation: vi.fn(),
  saveAnchor: vi.fn(),
  saveCmaMode: vi.fn(),
  saveDeductions: vi.fn(),
  saveDrawdown: vi.fn(),
  saveRates: vi.fn(),
  saveRateSet: vi.fn(),
}));
cachedMock("@/actions/portfolio", () => ({
  addPortfolioAccount: vi.fn(),
  addPortfolioSecurity: vi.fn(),
  addPortfolioTransaction: vi.fn(),
  deletePortfolioAccount: vi.fn(),
  deletePortfolioSecurity: vi.fn(),
  deletePortfolioTransaction: vi.fn(),
  editPortfolioAccount: vi.fn(),
  editPortfolioSecurity: vi.fn(),
  editPortfolioTransaction: vi.fn(),
  fetchPortfolioQuotes: vi.fn(),
  updatePortfolioQuotes: vi.fn(),
  uploadPortfolio: vi.fn(),
}));
cachedMock("@/actions/scenarios", () => ({
  adoptScenario: vi.fn(),
  createScenario: vi.fn(),
  deleteScenario: vi.fn(),
  enterScenario: vi.fn(),
  leaveScenario: vi.fn(),
  rejectScenario: vi.fn(),
}));
cachedMock("@/actions/schedule", () => ({
  removeExpenseLine: vi.fn(),
  removeIncomeLine: vi.fn(),
  saveExpenseLine: vi.fn(),
  saveIncomeLine: vi.fn(),
}));
cachedMock("@/actions/targets", () => ({
  mapByName: vi.fn(),
  mapCategory: vi.fn(),
  syncTargetsFromPortfolio: vi.fn(),
}));

cachedMock("@/store/household", () => ({
  amend: vi.fn(),
  getBaseline: vi.fn(),
  getClosesBack: vi.fn(),
  getCompared: vi.fn(),
  getHousehold: vi.fn(),
  getOpened: vi.fn(),
  getScenario: vi.fn(),
  getScenarios: vi.fn(),
  getSinceClose: vi.fn(),
  getSourcesDaysAgo: vi.fn(),
  isCloseDue: vi.fn(),
  readClosesBefore: vi.fn(),
  readHeld: vi.fn(),
  readShown: vi.fn(),
}));
cachedMock("@/store/portfolio", () => ({
  amendPortfolio: vi.fn(),
  getPortfolio: vi.fn(),
  getPortfolioFeed: vi.fn(),
  readStoredPortfolio: vi.fn(),
  storePortfolio: vi.fn(),
}));

cachedSpy("@/components/app/organisms/curve-chart");
cachedSpy("@/components/app/organisms/futures-fan");
cachedSpy("@/components/app/organisms/futures-wall");
cachedSpy("@/components/app/organisms/glide-chart");
cachedSpy("@/components/app/organisms/performance-chart");
cachedSpy("@/components/app/organisms/progress-chart");
cachedSpy("@/components/app/organisms/projection-chart");
cachedSpy("@/components/app/organisms/track-record");
cachedSpy("@/engine/projection");
cachedSpy("@/hooks/use-futures");
cachedSpy("@/lib/landed");
cachedSpy("@/lib/moved");
