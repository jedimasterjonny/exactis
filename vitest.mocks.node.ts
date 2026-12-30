import { vi } from "vitest";

declare global {
  var _exactisVitestNodeMocks: Map<string, Record<string, unknown>> | undefined;
}

const cache: Map<
  string,
  Record<string, unknown>
> = (globalThis._exactisVitestNodeMocks ??= new Map<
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
cachedMock("next/cache", () => ({
  cacheLife: vi.fn(),
  cacheTag: vi.fn(),
  io: vi.fn(),
  refresh: vi.fn(),
  updateTag: vi.fn(),
}));
cachedMock("next/headers", () => ({ cookies: vi.fn() }));
vi.doMock("next/navigation", async (importOriginal) => {
  const existing = cache.get("next/navigation");
  if (existing !== undefined) {
    return existing;
  }
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = { ...actual, redirect: vi.fn() };
  cache.set("next/navigation", mocked);
  return mocked;
});

cachedSpy("@/data/household");
cachedSpy("@/db/client");
cachedSpy("@/lib/portfolio-file");
cachedSpy("@/lib/portfolio-fx");
cachedSpy("@/lib/portfolio-inflation");
cachedSpy("@/lib/scenario");
cachedSpy("@/lib/session");
