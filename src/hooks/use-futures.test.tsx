import type { RenderHookResult } from "@testing-library/react";

import { act, renderHook } from "@testing-library/react";
import { Activity } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Account } from "@/data/accounts";
import type { Spread } from "@/data/plan";
import type { Breaks, Future, Sensitivity, Trial } from "@/engine/futures";
import type { Slice, Tried, TriedBatch } from "@/hooks/futures.worker";

import { expenseLines } from "@/data/expenses.fixture";
import { incomeLines } from "@/data/income.fixture";
import { retiringAt } from "@/data/milestones";
import { working } from "@/data/owners.fixture";
import {
  breaksIn,
  defaultSeed,
  futuresOf,
  lastingAt,
  lastingOn,
  lastsTried,
  readingOf,
  sensitivityIn,
} from "@/engine/futures";
import { FuturesWorker } from "@/test/futures-worker";

import {
  drawAgain,
  forget,
  useBreaks,
  useFutures,
  useLastingAt,
  useLastingOn,
  usePool,
  useSeed,
  useSensitivity,
} from "./use-futures";

// An ISA drawn £1,000 a month over three years at 5%, straying 15% a
// year, so each future is drawn in a moment and no two alike.
const isa: Account = {
  balance: 30000,
  growth: { kind: "plan" },
  id: 1,
  kind: "tax-free",
  name: "ISA",
  owner: 1,
};

const accounts = [isa];

const schedule = {
  expenses: [{ ...expenseLines[0], amount: 1000, growth: "nominal" as const }],
  income: [],
};

const plan = {
  born: 1992,
  from: 2026,
  inflation: 0.02,
  month: 0,
  owners: [working],
  rate: 0.05,
  retires: 92,
  years: 3,
};

const spread = { inflation: 0.02, rate: 0.15 };

// How long a worker takes over a slice, in milliseconds: under the 200
// the screen is handed what has come back at most every.
const took = 150;

// One message posted to the worker.
type Posted = Slice | Tried | TriedBatch;

// A worker that keeps the place in the run of each slice it is handed,
// and of each future it is handed to try, with all it was handed to try
// it, and takes a while over each.
class Watched extends FuturesWorker {
  public readonly batches: TriedBatch[] = [];

  public readonly handed: number[] = [];

  public readonly posted: Tried[] = [];

  public readonly tried: number[] = [];

  protected override readonly took = took;

  public override postMessage(posted: Posted): void {
    if ("futures" in posted) {
      this.batches.push(posted);
    } else if ("trial" in posted) {
      this.tried.push(posted.future);
      this.posted.push(posted);
    } else {
      this.handed.push(posted.from);
    }
    super.postMessage(posted);
  }
}

// Every try on its way landed, and every one it leads to.
async function landed(): Promise<void> {
  await act(async () => {
    await vi.runAllTimersAsync();
  });
}

// The workers the hook starts, in the order it starts them, on a clock
// faked so a test says when each slice lands, in a browser saying it
// has the cores given, two unless told otherwise.
function watchWorkers(cores = 2): readonly Watched[] {
  vi.spyOn(navigator, "hardwareConcurrency", "get").mockReturnValue(cores);
  const started: Watched[] = [];
  vi.stubGlobal(
    "Worker",
    vi.fn(function start() {
      const worker = new Watched();
      started.push(worker);
      return worker;
    }),
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  return started;
}

describe("useFutures", () => {
  const futuresCache = new Map<string, readonly Future[]>();

  function expectedFutures(over: {
    readonly count: number;
    readonly plan: typeof plan;
    readonly seed?: number;
    readonly spread: Spread;
  }): readonly Future[] {
    const key = JSON.stringify([over.plan, over.seed, over.spread]);
    let cached = futuresCache.get(key);
    if (cached === undefined || cached.length < over.count) {
      cached = futuresOf(accounts, schedule, over).take(over.count).toArray();
      futuresCache.set(key, cached);
    }
    return cached.slice(0, over.count);
  }

  // Each test opens a page of its own, with no run kept from the last.
  beforeEach(() => {
    forget();
  });

  // 24 futures are three slices, the last of four: the two workers are
  // handed the first
  // two, and the first back is handed the third while the other, with
  // nothing left to hand it, is let go. The first two land together at
  // 150 ms and are handed over together at 200, so the screen never
  // shows the count between them; the third lands at 300 and finishes
  // the run, which is handed over at once.
  it("draws the plan's futures on two workers a slice at a time, handing over what has landed every 200 ms and the whole run once it is drawn", () => {
    const started = watchWorkers();
    const run = { count: 24, plan, spread };
    const { result } = renderHook(() => useFutures(accounts, schedule, run));

    expect(result.current).toStrictEqual({ futures: [], isDone: false });
    expect(started.map(({ handed }) => handed)).toStrictEqual([[0], [10]]);
    act(() => {
      vi.advanceTimersByTime(took);
    });
    expect(started.map(({ handed }) => handed)).toStrictEqual([[0, 20], [10]]);
    expect(result.current).toStrictEqual({ futures: [], isDone: false });
    act(() => {
      vi.advanceTimersByTime(200 - took);
    });
    expect(result.current).toStrictEqual({
      futures: expectedFutures({ ...run, count: 20 }),
      isDone: false,
    });
    act(() => {
      vi.advanceTimersByTime(took);
    });

    expect(result.current).toStrictEqual({
      futures: expectedFutures(run),
      isDone: true,
    });
    for (const worker of started) {
      expect(worker.terminate).toHaveBeenCalled();
    }
  });

  // The old plan's third slice is still on its way when the plan
  // changes, and lands on a handler taken off.
  it("drops what was drawn for a plan changed part way, hearing nothing more from its workers, and draws the new one's", () => {
    const started = watchWorkers();
    const changed = { ...plan, rate: 0.08 };
    const { rerender, result } = renderHook(
      ({ drawnFor }) =>
        useFutures(accounts, schedule, { count: 30, plan: drawnFor, spread }),
      { initialProps: { drawnFor: plan } },
    );
    act(() => {
      vi.advanceTimersByTime(took);
    });

    rerender({ drawnFor: changed });

    expect(result.current).toStrictEqual({ futures: [], isDone: false });
    expect(started).toHaveLength(4);
    for (const worker of started.slice(0, 2)) {
      expect(worker.terminate).toHaveBeenCalled();
      expect(worker.onmessage).toBeNull();
    }
    act(() => {
      vi.runAllTimers();
    });
    expect(result.current).toStrictEqual({
      futures: expectedFutures({ count: 30, plan: changed, spread }),
      isDone: true,
    });
  });

  // Next hides a route navigated away from rather than taking it down,
  // which clears its effects and runs them again when it is shown; a run
  // done before it was hidden is still done, with nothing left to draw.
  it("is still done when the screen is hidden and shown again, starting no worker", () => {
    const started = watchWorkers();
    const mode = { current: "visible" as "hidden" | "visible" };
    const run = { count: 5, plan, spread };
    const { rerender, result } = renderHook(
      () => useFutures(accounts, schedule, run),
      {
        wrapper: ({ children }) => (
          <Activity mode={mode.current}>{children}</Activity>
        ),
      },
    );
    act(() => {
      vi.runAllTimers();
    });

    mode.current = "hidden";
    rerender();
    mode.current = "visible";
    rerender();

    expect(started).toHaveLength(1);
    expect(result.current.futures).toHaveLength(5);
    expect(result.current.isDone).toBe(true);
  });

  // Hidden once the first two of three slices are back, the third still
  // on its way: shown again, the run carries on from the slices it has,
  // handing the third out again rather than starting over, and it ends
  // on the same futures.
  it("carries a run hidden part way on from the slices it has when shown again", () => {
    const started = watchWorkers();
    const mode = { current: "visible" as "hidden" | "visible" };
    const run = { count: 30, plan, spread };
    const { rerender, result } = renderHook(
      () => useFutures(accounts, schedule, run),
      {
        wrapper: ({ children }) => (
          <Activity mode={mode.current}>{children}</Activity>
        ),
      },
    );
    act(() => {
      vi.advanceTimersByTime(took);
    });

    mode.current = "hidden";
    rerender();
    mode.current = "visible";
    rerender();
    act(() => {
      vi.runAllTimers();
    });

    expect(started.map(({ handed }) => handed)).toStrictEqual([
      [0, 20],
      [10],
      [20],
    ]);
    expect(result.current).toStrictEqual({
      futures: expectedFutures(run),
      isDone: true,
    });
  });

  // The second screen is handed the plan in objects of its own, as a
  // route rendered afresh is, and reads it as the plan it is.
  it("hands a screen opened over the same plan the run another drew, starting no worker", () => {
    const started = watchWorkers();
    const run = { count: 5, plan, spread };
    const { unmount } = renderHook(() => useFutures(accounts, schedule, run));
    act(() => {
      vi.runAllTimers();
    });
    unmount();

    const { result } = renderHook(() =>
      useFutures([{ ...isa }], { ...schedule }, { ...run, plan: { ...plan } }),
    );

    expect(started).toHaveLength(1);
    expect(result.current).toStrictEqual({
      futures: expectedFutures(run),
      isDone: true,
    });
  });

  // Taken down once the first two of three slices are back, the third
  // still on its way: the next screen draws the third alone.
  it("carries a run another screen left part way on from the slices it drew", () => {
    const started = watchWorkers();
    const run = { count: 30, plan, spread };
    const { unmount } = renderHook(() => useFutures(accounts, schedule, run));
    act(() => {
      vi.advanceTimersByTime(took);
    });
    unmount();

    const { result } = renderHook(() => useFutures(accounts, schedule, run));

    expect(result.current.futures).toHaveLength(20);
    act(() => {
      vi.runAllTimers();
    });
    expect(started.map(({ handed }) => handed)).toStrictEqual([
      [0, 20],
      [10],
      [20],
    ]);
    expect(result.current).toStrictEqual({
      futures: expectedFutures(run),
      isDone: true,
    });
  });

  // Drawn again once the first two of three slices are back, the third
  // still on its way: what has landed is of no use, and the run starts
  // over from the seed drawn, here 7.
  it("draws the futures again from a seed of their own, dropping what was drawn", () => {
    const started = watchWorkers();
    vi.spyOn(crypto, "getRandomValues").mockReturnValue(new Uint32Array([7]));
    const run = { count: 30, plan, spread };
    const { result } = renderHook(() => useFutures(accounts, schedule, run));
    act(() => {
      vi.advanceTimersByTime(took);
    });

    act(() => {
      drawAgain();
    });

    expect(result.current).toStrictEqual({ futures: [], isDone: false });
    act(() => {
      vi.runAllTimers();
    });
    expect(started.map(({ handed }) => handed)).toStrictEqual([
      [0, 20],
      [10],
      [0, 20],
      [10],
    ]);
    expect(result.current).toStrictEqual({
      futures: expectedFutures({ ...run, seed: 7 }),
      isDone: true,
    });
  });

  it("draws a plan changed after the futures were drawn again from the seed they were drawn from", () => {
    watchWorkers();
    vi.spyOn(crypto, "getRandomValues").mockReturnValue(new Uint32Array([7]));
    const changed = { ...plan, rate: 0.08 };
    const { rerender, result } = renderHook(
      ({ drawnFor }) =>
        useFutures(accounts, schedule, { count: 5, plan: drawnFor, spread }),
      { initialProps: { drawnFor: plan } },
    );
    act(() => {
      drawAgain();
    });

    rerender({ drawnFor: changed });
    act(() => {
      vi.runAllTimers();
    });

    expect(result.current).toStrictEqual({
      futures: expectedFutures({ count: 5, plan: changed, seed: 7, spread }),
      isDone: true,
    });
  });

  // The household's and a comparison's side by side, as the dashboard
  // draws them while a scenario is open: each is drawn once, on two
  // workers of its own, and neither drops the other's.
  it("draws two screens over different plans side by side, each its own futures, neither dropping the other's", () => {
    const started = watchWorkers();
    const household = { count: 30, plan, spread };
    const compared = { ...household, plan: { ...plan, rate: 0.08 } };
    const { result: householdBoard } = renderHook(() =>
      useFutures(accounts, schedule, household),
    );
    const { result: comparedBoard } = renderHook(() =>
      useFutures(accounts, schedule, compared),
    );

    act(() => {
      vi.runAllTimers();
    });

    expect(started.map(({ handed }) => handed)).toStrictEqual([
      [0, 20],
      [10],
      [0, 20],
      [10],
    ]);
    expect(householdBoard.current).toStrictEqual({
      futures: expectedFutures(household),
      isDone: true,
    });
    expect(comparedBoard.current).toStrictEqual({
      futures: expectedFutures(compared),
      isDone: true,
    });
  });

  // The comparison is changed part way, as a scenario edited is, and
  // its first run, read after the household's but by no screen now, is
  // the one dropped: the household's carries on from its slices rather
  // than starting over, and the comparison changed back draws afresh.
  it("drops the run read longest ago that no screen still reads for a third, and the two still read carry on", () => {
    const started = watchWorkers();
    const household = { count: 30, plan, spread };
    const compared = { ...household, plan: { ...plan, rate: 0.08 } };
    const edited = { ...household, plan: { ...plan, rate: 0.03 } };
    const { result: householdBoard } = renderHook(() =>
      useFutures(accounts, schedule, household),
    );
    const { rerender, result: comparedBoard } = renderHook(
      ({ over }) => useFutures(accounts, schedule, over),
      { initialProps: { over: compared } },
    );
    act(() => {
      vi.advanceTimersByTime(took);
    });

    rerender({ over: edited });
    act(() => {
      vi.runAllTimers();
    });

    expect(started.map(({ handed }) => handed)).toStrictEqual([
      [0, 20],
      [10],
      [0, 20],
      [10],
      [0, 20],
      [10],
    ]);
    expect(householdBoard.current).toStrictEqual({
      futures: expectedFutures(household),
      isDone: true,
    });
    expect(comparedBoard.current).toStrictEqual({
      futures: expectedFutures(edited),
      isDone: true,
    });
    rerender({ over: compared });
    expect(comparedBoard.current).toStrictEqual({ futures: [], isDone: false });
    expect(householdBoard.current.isDone).toBe(true);
  });

  // A third screen opened beside the two over a plan of its own: a run
  // a screen is reading is kept past two, so none is dropped from under
  // the screen showing it.
  it("keeps every run a screen is reading past two, so three screens over three plans side by side each draw their own", () => {
    const started = watchWorkers();
    const household = { count: 30, plan, spread };
    const compared = { ...household, plan: { ...plan, rate: 0.08 } };
    const third = { ...household, plan: { ...plan, rate: 0.03 } };
    const { result: householdBoard } = renderHook(() =>
      useFutures(accounts, schedule, household),
    );
    const { result: comparedBoard } = renderHook(() =>
      useFutures(accounts, schedule, compared),
    );
    const { result: thirdBoard } = renderHook(() =>
      useFutures(accounts, schedule, third),
    );

    act(() => {
      vi.runAllTimers();
    });

    expect(started).toHaveLength(6);
    expect(householdBoard.current).toStrictEqual({
      futures: expectedFutures(household),
      isDone: true,
    });
    expect(comparedBoard.current).toStrictEqual({
      futures: expectedFutures(compared),
      isDone: true,
    });
    expect(thirdBoard.current).toStrictEqual({
      futures: expectedFutures(third),
      isDone: true,
    });
  });

  // The household's drawn, a comparison is opened beside it and drawn
  // in turn: none of its hand-overs is the household's, so the
  // household's screen is not drawn again for any of them.
  it("does not draw a screen again for another run's hand-overs", () => {
    watchWorkers();
    const household = { count: 5, plan, spread };
    const compared = { count: 30, plan: { ...plan, rate: 0.08 }, spread };
    let timesDrawn = 0;
    renderHook(() => {
      timesDrawn += 1;
      return useFutures(accounts, schedule, household);
    });
    act(() => {
      vi.runAllTimers();
    });
    const drawnBefore = timesDrawn;

    const { result: comparedBoard } = renderHook(() =>
      useFutures(accounts, schedule, compared),
    );
    act(() => {
      vi.runAllTimers();
    });

    expect(comparedBoard.current.isDone).toBe(true);
    expect(timesDrawn).toBe(drawnBefore);
  });

  // Both drawn part way, the third slice of each still on its way, when
  // the futures are drawn again, here from the seed 7.
  it("draws every run kept again from the one seed drawn, dropping what was drawn of each", () => {
    watchWorkers();
    vi.spyOn(crypto, "getRandomValues").mockReturnValue(new Uint32Array([7]));
    const household = { count: 30, plan, spread };
    const compared = { ...household, plan: { ...plan, rate: 0.08 } };
    const { result: householdBoard } = renderHook(() =>
      useFutures(accounts, schedule, household),
    );
    const { result: comparedBoard } = renderHook(() =>
      useFutures(accounts, schedule, compared),
    );
    act(() => {
      vi.advanceTimersByTime(took);
    });

    act(() => {
      drawAgain();
    });

    expect(householdBoard.current).toStrictEqual({
      futures: [],
      isDone: false,
    });
    expect(comparedBoard.current).toStrictEqual({ futures: [], isDone: false });
    act(() => {
      vi.runAllTimers();
    });
    expect(householdBoard.current).toStrictEqual({
      futures: expectedFutures({ ...household, seed: 7 }),
      isDone: true,
    });
    expect(comparedBoard.current).toStrictEqual({
      futures: expectedFutures({ ...compared, seed: 7 }),
      isDone: true,
    });
  });

  it("forgets every run kept", () => {
    watchWorkers();
    const household = { count: 5, plan, spread };
    const compared = { ...household, plan: { ...plan, rate: 0.08 } };
    const { unmount } = renderHook(() =>
      useFutures(accounts, schedule, household),
    );
    const { unmount: unmountCompared } = renderHook(() =>
      useFutures(accounts, schedule, compared),
    );
    act(() => {
      vi.runAllTimers();
    });
    unmount();
    unmountCompared();

    forget();

    expect(
      renderHook(() => useFutures(accounts, schedule, household)).result
        .current,
    ).toStrictEqual({ futures: [], isDone: false });
    expect(
      renderHook(() => useFutures(accounts, schedule, compared)).result.current,
    ).toStrictEqual({ futures: [], isDone: false });
  });

  // 40 futures are four slices, the first three handed to the three
  // workers at once, and the fourth to whichever comes back first; and a
  // browser saying it has none is drawn for on one.
  it("draws on a worker for each core the browser says it has", () => {
    const started = watchWorkers(3);
    renderHook(() =>
      useFutures(accounts, schedule, { count: 40, plan, spread }),
    );

    expect(started.map(({ handed }) => handed)).toStrictEqual([
      [0],
      [10],
      [20],
    ]);
    act(() => {
      vi.runAllTimers();
    });
    expect(started.map(({ handed }) => handed)).toStrictEqual([
      [0, 30],
      [10],
      [20],
    ]);
    vi.spyOn(navigator, "hardwareConcurrency", "get").mockReturnValue(0);
    renderHook(() =>
      useFutures(accounts, schedule, {
        count: 40,
        plan: { ...plan, rate: 0.03 },
        spread,
      }),
    );
    expect(started).toHaveLength(4);
  });

  // 100 futures are ten slices, but a browser saying it has sixteen
  // cores draws them on four workers; and one giving no count at all, as
  // a browser may leave it unsaid, draws on one rather than none.
  it("draws on four workers at most, and on one where the browser gives no count", () => {
    const started = watchWorkers(16);
    renderHook(() =>
      useFutures(accounts, schedule, { count: 100, plan, spread }),
    );

    expect(started).toHaveLength(4);
    vi.stubGlobal("navigator", {});
    renderHook(() =>
      useFutures(accounts, schedule, {
        count: 100,
        plan: { ...plan, rate: 0.03 },
        spread,
      }),
    );
    expect(started).toHaveLength(5);
  });

  it("stops the workers when the screen is taken down", () => {
    const started = watchWorkers();
    const { unmount } = renderHook(() =>
      useFutures(accounts, schedule, { count: 20, plan, spread }),
    );

    unmount();

    expect(started).toHaveLength(2);
    for (const worker of started) {
      expect(worker.terminate).toHaveBeenCalled();
      expect(worker.onmessage).toBeNull();
    }
  });

  it("is done at once with nothing to draw, starting no worker", () => {
    const started = watchWorkers();
    const { result } = renderHook(() =>
      useFutures(accounts, schedule, { count: 0, plan, spread }),
    );

    expect(result.current).toStrictEqual({ futures: [], isDone: true });
    expect(started).toHaveLength(0);
  });
});

describe("useSeed", () => {
  // Each test opens a page of its own, with no seed drawn by the last.
  beforeEach(() => {
    forget();
  });

  it("reads the seed every run starts from, and the one drawn once the futures are drawn again", () => {
    vi.spyOn(crypto, "getRandomValues").mockReturnValue(new Uint32Array([7]));
    const { result } = renderHook(() => useSeed());

    expect(result.current).toBe(defaultSeed);

    act(() => {
      drawAgain();
    });

    expect(result.current).toBe(7);
  });
});

describe("useBreaks", () => {
  // Each test opens a page of its own, with no run kept from the last.
  beforeEach(() => {
    forget();
  });

  // Retiring at 36, inside the plan's three years, so the age is searched
  // as well as the spending.
  const run = { count: 10, plan: retiringAt(plan, 36), spread };

  // The run's ten futures, drawn on one worker by a screen left open.
  function drawn(): readonly Future[] {
    const { result } = renderHook(() => useFutures(accounts, schedule, run));
    act(() => {
      vi.runAllTimers();
    });
    return result.current.futures;
  }

  // Where the futures given break, searched on a pool of the screen's
  // own over the run, as the card searches them.
  function searching(
    futures: readonly Future[],
  ): RenderHookResult<Breaks | undefined, unknown> {
    return renderHook(() =>
      useBreaks(usePool(accounts, schedule, run), { futures, plan: run.plan }),
    );
  }

  // Whether one of the run's futures lasts tried as given, on the test's
  // own thread.
  const triedCache = new Map<string, boolean>();
  async function tried(trial: Trial, future: number): Promise<boolean> {
    const key = `${JSON.stringify(trial)}:${String(future)}`;
    let hasLasted = triedCache.get(key);
    if (hasLasted === undefined) {
      hasLasted = lastsTried(accounts, schedule, { ...run, future, trial });
      triedCache.set(key, hasLasted);
    }
    return Promise.resolve(hasLasted);
  }

  let cachedOneLane: Breaks | undefined;
  async function oneLaneBreaks(futures: readonly Future[]): Promise<Breaks> {
    cachedOneLane ??= await breaksIn(futures, run.plan, { lanes: 1, tried });
    return cachedOneLane;
  }

  // A worker taking the time given over what it is handed.
  function taking(took: number): typeof FuturesWorker {
    return class extends FuturesWorker {
      protected override readonly took = took;
    };
  }

  it("waits with no workers started while futures are undefined", () => {
    const started = watchWorkers();
    const { result } = renderHook(() =>
      useBreaks(usePool(accounts, schedule, run), {
        futures: undefined,
        plan: run.plan,
      }),
    );

    expect(result.current).toBeUndefined();
    expect(started).toHaveLength(0);
  });

  it("ignores a breaks search that resolves after the screen unmounts", async () => {
    watchWorkers();
    const emptyRun = { ...run, count: 0 };
    const { result: drawnEmpty } = renderHook(() =>
      useFutures(accounts, schedule, emptyRun),
    );
    const emptyFutures = drawnEmpty.current.futures;
    const { unmount } = renderHook(() =>
      useBreaks(usePool(accounts, schedule, emptyRun), {
        futures: emptyFutures,
        plan: emptyRun.plan,
      }),
    );
    unmount();
    await landed();

    const { result } = renderHook(() =>
      useBreaks(usePool(accounts, schedule, emptyRun), {
        futures: emptyFutures,
        plan: emptyRun.plan,
      }),
    );
    expect(result.current).toBeUndefined();
  });

  // Ten futures to the slice, the run is one slice on one worker, and
  // the search starts two more, each handed one future at a time; the
  // household's run beside it, five futures on a worker of its own, is
  // left unsearched. The two find the figures one lane finds, in
  // brackets of their own, since which future lands first is the
  // workers', and the count at an age off either is the same. The two
  // are kept for the screen once the search lands, and let go with it.
  it("searches a run drawn whole for where it breaks on two workers trying a future at a time, keeps it with that run alone, and keeps the workers until the screen is taken down", async () => {
    const started = watchWorkers();
    const household = { count: 5, plan, spread };
    const { result: other } = renderHook(() =>
      useFutures(accounts, schedule, household),
    );
    const futures = drawn();
    const { result, unmount } = searching(futures);

    expect(result.current).toBeUndefined();
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    const oneLane = await oneLaneBreaks(futures);
    const countedAt = async (
      ages: Breaks["ages"],
      age: number,
    ): Promise<number> => {
      expect(ages).toHaveLength(10);
      return (await lastingAt(ages ?? [], age, { lanes: 1, tried })).lasted;
    };
    expect({
      age: result.current?.age,
      cut: result.current?.cut,
    }).toStrictEqual({ age: oneLane.age, cut: oneLane.cut });
    for (const age of [35, 37]) {
      expect(await countedAt(result.current?.ages, age)).toBe(
        await countedAt(oneLane.ages, age),
      );
    }
    const [, , ...searchers] = started;
    expect(searchers).toHaveLength(2);
    for (const worker of searchers) {
      expect(worker.tried.length).toBeGreaterThan(0);
      expect(worker.terminate).not.toHaveBeenCalled();
    }
    unmount();
    for (const worker of searchers) {
      expect(worker.terminate).toHaveBeenCalled();
      expect(worker.onmessage).toBeNull();
    }
    const { result: again } = renderHook(() =>
      useBreaks(usePool([{ ...isa }], { ...schedule }, { ...run }), {
        futures,
        plan: { ...run.plan },
      }),
    );
    expect(again.current).toStrictEqual(result.current);
    expect(started).toHaveLength(4);
    expect(
      renderHook(() =>
        useBreaks(usePool(accounts, schedule, household), {
          futures: other.current.futures,
          plan,
        }),
      ).result.current,
    ).toBeUndefined();
  });

  // Taken down after the first two tries are back, others on their way.
  it("stops the workers when the screen is taken down part way, and searches afresh when opened again", () => {
    const started = watchWorkers();
    const futures = drawn();
    const { unmount } = searching(futures);
    act(() => {
      vi.advanceTimersByTime(took);
    });

    unmount();

    const [, ...searchers] = started;
    for (const worker of searchers) {
      expect(worker.terminate).toHaveBeenCalled();
      expect(worker.onmessage).toBeNull();
    }
    const { result } = searching(futures);
    act(() => {
      vi.advanceTimersByTime(took);
    });
    expect(result.current).toBeUndefined();
    expect(started).toHaveLength(5);
  });

  // Two screens read the one run, the second's worker a minute over the
  // slice the first's draws in 150 ms, and a third, opened once the run
  // is drawn, searches it. The second's slice lands after the search,
  // handing the run over again, and where it breaks is kept with it, so
  // the third reads it still and searches nothing again.
  it("keeps where a run breaks when another screen hands the run over after the search", async () => {
    const started = watchWorkers();
    const watching = globalThis.Worker;
    renderHook(() => useFutures(accounts, schedule, run));
    vi.stubGlobal("Worker", taking(60000));
    renderHook(() => useFutures(accounts, schedule, run));
    vi.stubGlobal("Worker", watching);
    act(() => {
      vi.advanceTimersByTime(took);
    });
    const { result } = renderHook(() => {
      const { futures } = useFutures(accounts, schedule, run);
      return useBreaks(usePool(accounts, schedule, run), {
        futures,
        plan: run.plan,
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000);
    });
    const breaks = result.current;
    const searchers = started.length;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });

    expect(breaks).toBeDefined();
    expect(result.current).toStrictEqual(breaks);
    expect(started).toHaveLength(searchers);
  });

  // As above, but the second screen's slice lands a second in, while
  // the run is searched: the search is begun again over the run handed
  // over, on the same two workers, and finds what one lane finds.
  it("searches the run afresh on the same workers when another screen hands it over while it is searched", async () => {
    const started = watchWorkers();
    const watching = globalThis.Worker;
    renderHook(() => useFutures(accounts, schedule, run));
    vi.stubGlobal("Worker", taking(1000));
    renderHook(() => useFutures(accounts, schedule, run));
    vi.stubGlobal("Worker", watching);
    act(() => {
      vi.advanceTimersByTime(took);
    });
    const { result } = renderHook(() => {
      const { futures } = useFutures(accounts, schedule, run);
      return {
        breaks: useBreaks(usePool(accounts, schedule, run), {
          futures,
          plan: run.plan,
        }),
        futures,
      };
    });
    const first = result.current.futures;
    const searchers = started.slice(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000 - took);
    });

    expect(result.current.futures).not.toBe(first);
    expect(result.current.futures).toStrictEqual(first);
    expect(result.current.breaks).toBeUndefined();
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    const oneLane = await oneLaneBreaks(first);
    expect({
      age: result.current.breaks?.age,
      cut: result.current.breaks?.cut,
    }).toStrictEqual({ age: oneLane.age, cut: oneLane.cut });
    expect(started).toHaveLength(3);
    expect(searchers).toHaveLength(2);
    for (const worker of searchers) {
      expect(worker.terminate).not.toHaveBeenCalled();
    }
  });
});

describe("useLastingAt", () => {
  // Each test opens a page of its own, the futures drawn from the seed
  // the engine draws from.
  beforeEach(() => {
    forget();
  });

  // £12,000 a year earned until the owner retires, as much as is spent,
  // so a year worked costs the savings nothing and retiring later lasts
  // in more of the futures.
  const earning = {
    ...schedule,
    income: [
      {
        ...incomeLines[0],
        amount: 12000,
        bonus: 0,
        feeds: null,
        growth: "nominal" as const,
        lastYear: null,
        rsu: 0,
        sacrifice: 0,
      },
    ],
  };

  // Retiring at 35 on the £30,000, of ten futures none last retiring at
  // 34, eight at 35 and all ten at 36 and 37. The search from 35 tries
  // one future at 36, which lasts and makes nine, so it leaves the eight
  // lasting at 35 open at 34, and the one it did not try open at 36 and
  // 37.
  const run = { plan: retiringAt(plan, 35), spread };

  // Where the run's ten futures break, searched a lane at a time on the
  // test's own thread, with the futures and how one is tried there.
  let cachedSearch:
    | undefined
    | {
        readonly breaks: Breaks;
        readonly futures: readonly Future[];
        readonly tried: (trial: Trial, future: number) => Promise<boolean>;
      };
  const cachedCounts = new Map<number, number>();

  async function searched(): Promise<{
    readonly breaks: Breaks;
    readonly futures: readonly Future[];
    readonly tried: (trial: Trial, future: number) => Promise<boolean>;
  }> {
    if (cachedSearch === undefined) {
      const futures = futuresOf(accounts, earning, run).take(10).toArray();
      const memo = new Map<string, boolean>();
      const tried = async (trial: Trial, future: number): Promise<boolean> => {
        const key = `${JSON.stringify(trial)}:${String(future)}`;
        let hasLasted = memo.get(key);
        if (hasLasted === undefined) {
          hasLasted = lastsTried(accounts, earning, { ...run, future, trial });
          memo.set(key, hasLasted);
        }
        return Promise.resolve(hasLasted);
      };
      const breaks = await breaksIn(futures, run.plan, { lanes: 1, tried });
      cachedSearch = { breaks, futures, tried };
    }
    return {
      breaks: structuredClone(cachedSearch.breaks),
      futures: cachedSearch.futures,
      tried: cachedSearch.tried,
    };
  }

  // The count at the age given off where the run breaks, as lastingAt
  // reads it a lane at a time on the test's own thread.
  async function countAt(
    { breaks, tried }: Awaited<ReturnType<typeof searched>>,
    age: number,
  ): Promise<number> {
    let count = cachedCounts.get(age);
    if (count === undefined) {
      count = (await lastingAt(breaks.ages ?? [], age, { lanes: 1, tried }))
        .lasted;
      cachedCounts.set(age, count);
    }
    return count;
  }

  // What the hook hands back over the breaks given, on a pool of the
  // screen's own over the run, the spread given or the run's, rendered
  // again with whichever the test gives next.
  function counting(
    breaks: Breaks | undefined,
  ): RenderHookResult<
    ReturnType<typeof useLastingAt>,
    { readonly breaks: Breaks | undefined; readonly over?: Spread }
  > {
    return renderHook(
      ({
        breaks: given,
        over = spread,
      }: {
        readonly breaks: Breaks | undefined;
        readonly over?: Spread;
      }) =>
        useLastingAt(usePool(accounts, earning, { ...run, spread: over }), {
          breaks: given,
          plan: run.plan,
        }),
      { initialProps: { breaks } },
    );
  }

  // An age given to the hook, as the card commits one.
  function give(
    result: { readonly current: ReturnType<typeof useLastingAt> },
    age: number,
  ): void {
    act(() => {
      result.current.onAge(age);
    });
  }

  // What each worker has been handed to try, in the order the workers
  // started and the order each was handed them.
  function trials(started: readonly Watched[]): readonly Trial[][] {
    return started.map(({ posted }) => posted.map(({ trial }) => trial));
  }

  it("counts at the plan's own age off the brackets, as the run's own lasted, starting no worker", async () => {
    const started = watchWorkers();
    const { breaks, futures } = await searched();
    const { result } = counting(breaks);

    await landed();

    expect(result.current.age).toBe(35);
    expect(result.current.lasted).toBe(readingOf(futures).lasted);
    expect(result.current.lasted).toBe(8);
    expect(started).toHaveLength(0);
  });

  it("counts another age given on two workers, each handed a future and the age alone over the plan as it was, and keeps them once it lands until the screen is taken down", async () => {
    const started = watchWorkers();
    const search = await searched();
    const before = structuredClone(run.plan);
    const { result, unmount } = counting(search.breaks);

    give(result, 34);

    expect(result.current.age).toBe(34);
    expect(result.current.lasted).toBeUndefined();
    await landed();
    expect(result.current.lasted).toBe(await countAt(search, 34));
    expect(started).toHaveLength(2);
    const posted = started.flatMap((worker) => worker.posted);
    expect(
      posted.map(({ future }) => future).toSorted((one, other) => one - other),
    ).toStrictEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    for (const { plan: on, trial } of posted) {
      expect(trial).toStrictEqual({ age: 34 });
      expect(on).toStrictEqual(run.plan);
    }
    expect(run.plan).toStrictEqual(before);
    for (const worker of started) {
      expect(worker.terminate).not.toHaveBeenCalled();
    }
    unmount();
    for (const worker of started) {
      expect(worker.terminate).toHaveBeenCalled();
      expect(worker.onmessage).toBeNull();
    }
  });

  // The count at 36 tries the one future left open there, on one worker
  // of the two it may start, and that future lasts, so it is settled at
  // 37 too.
  it("starts a worker only for a try that finds none free, reads an age counted before at once, and counts off the brackets the counts before narrowed", async () => {
    const started = watchWorkers();
    const { breaks } = await searched();
    const { result } = counting(breaks);
    give(result, 36);
    await landed();

    expect(result.current.lasted).toBe(10);
    expect(started.map(({ tried }) => tried)).toStrictEqual([[9]]);
    give(result, 37);
    await landed();
    expect(result.current.lasted).toBe(10);
    give(result, 36);
    expect(result.current.lasted).toBe(10);
    expect(started).toHaveLength(1);
  });

  // The plan's own age is read and then 34 is given before its count
  // lands, and 36 once the first two tries at 34 are back, two more on
  // their way. The one future open at 36 waits for a worker, and the
  // first back takes it; the other, with nothing waiting, is left free.
  it("drops a count's queue when another age is given, counting the newer age on the same workers and dropping what the older would land", async () => {
    const started = watchWorkers();
    const search = await searched();
    const { result } = counting(search.breaks);
    give(result, 34);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(took);
    });

    give(result, 36);

    for (const worker of started) {
      expect(worker.terminate).not.toHaveBeenCalled();
      expect(worker.onmessage).not.toBeNull();
    }
    await landed();
    expect(result.current.lasted).toBe(10);
    expect(trials(started)).toStrictEqual([
      [{ age: 34 }, { age: 34 }, { age: 36 }],
      [{ age: 34 }, { age: 34 }],
    ]);
    give(result, 35);
    expect(result.current.lasted).toBeUndefined();
    await landed();
    expect(result.current.lasted).toBe(8);
    give(result, 34);
    expect(result.current.lasted).toBeUndefined();
    await landed();
    expect(result.current.lasted).toBe(await countAt(search, 34));
    expect(started).toHaveLength(2);
  });

  // 36 is given while both workers try 34, so its one try waits for a
  // worker, and 37 before either is back: the try at 36 is never
  // posted, and the one at 37 is.
  it("posts none of a dropped count's tries still waiting for a worker", async () => {
    const started = watchWorkers();
    const { breaks } = await searched();
    const { result } = counting(breaks);
    give(result, 34);

    give(result, 36);
    give(result, 37);
    await landed();

    expect(result.current.lasted).toBe(10);
    expect(trials(started)).toStrictEqual([
      [{ age: 34 }, { age: 37 }],
      [{ age: 34 }],
    ]);
  });

  // 36 leaves one future open, its one try posted at once, and 34 is
  // given before it lands, so the count at 36 is done once it lands and
  // is neither shown nor kept: 36 given again counts afresh.
  it("keeps no count dropped whose last tries land after another age is given", async () => {
    const started = watchWorkers();
    const search = await searched();
    const { result } = counting(search.breaks);
    give(result, 36);

    give(result, 34);
    await landed();

    expect(result.current.lasted).toBe(await countAt(search, 34));
    give(result, 36);
    expect(result.current.lasted).toBeUndefined();
    await landed();
    expect(result.current.lasted).toBe(10);
    expect(
      started.flatMap(({ posted }) =>
        posted.flatMap(({ future, trial }) =>
          "age" in trial && trial.age === 36 ? [future] : [],
        ),
      ),
    ).toStrictEqual([9, 9]);
  });

  // Next hides a route navigated away from rather than taking it down,
  // which clears its effects and runs them again when it is shown, its
  // state kept.
  it("stops the pool when the screen is hidden, and counts the age given afresh on workers it starts again when shown, which serve the counts after", async () => {
    const started = watchWorkers();
    const search = await searched();
    const mode = { current: "visible" as "hidden" | "visible" };
    const { rerender, result } = renderHook(
      () =>
        useLastingAt(usePool(accounts, earning, run), {
          breaks: search.breaks,
          plan: run.plan,
        }),
      {
        wrapper: ({ children }) => (
          <Activity mode={mode.current}>{children}</Activity>
        ),
      },
    );
    give(result, 34);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(took);
    });

    mode.current = "hidden";
    rerender();

    for (const worker of started) {
      expect(worker.terminate).toHaveBeenCalled();
      expect(worker.onmessage).toBeNull();
    }
    mode.current = "visible";
    rerender();
    await landed();
    expect(result.current.age).toBe(34);
    expect(result.current.lasted).toBe(await countAt(search, 34));
    expect(started).toHaveLength(4);
    give(result, 36);
    await landed();
    expect(result.current.lasted).toBe(10);
    expect(started).toHaveLength(4);
  });

  // The run searched again hands where it breaks in a new object, as a
  // plan changed and changed back hands the run kept for it: the age
  // given, the count at 36 kept and the brackets it narrowed are all the
  // old one's, and so is the count at 34 on its way, dropped.
  it("drops the age given, every count and the brackets for where the run breaks handed afresh, dropping a count on its way, so the age reads the plan's again", async () => {
    const started = watchWorkers();
    const first = await searched();
    const again = await searched();
    const { rerender, result } = counting(first.breaks);
    give(result, 36);
    await landed();
    give(result, 34);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(took);
    });

    rerender({ breaks: again.breaks });

    expect(result.current.age).toBe(35);
    expect(result.current.lasted).toBeUndefined();
    await landed();
    expect(result.current.lasted).toBe(8);
    give(result, 36);
    expect(result.current.lasted).toBeUndefined();
    await landed();
    expect(result.current.lasted).toBe(10);
    expect(started).toHaveLength(2);
    for (const worker of started) {
      expect(worker.terminate).not.toHaveBeenCalled();
    }
  });

  // The spread handed afresh, as a plan changed hands the run in new
  // objects, while 34 is counted, two tries on their way: the count
  // starts afresh on two workers of the new run's.
  it("stops the pool for a run changed, the next try starting workers of the new run's own", async () => {
    const started = watchWorkers();
    const search = await searched();
    const { rerender, result } = counting(search.breaks);
    give(result, 34);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(took);
    });

    rerender({ breaks: search.breaks, over: { ...spread } });

    const [old, older, ...fresh] = started;
    for (const worker of [old, older]) {
      expect(worker?.terminate).toHaveBeenCalled();
      expect(worker?.onmessage).toBeNull();
    }
    expect(fresh).toHaveLength(2);
    await landed();
    expect(result.current.lasted).toBe(await countAt(search, 34));
    expect(started).toHaveLength(4);
    for (const worker of fresh) {
      expect(worker.terminate).not.toHaveBeenCalled();
    }
  });

  it("counts nothing, starting no worker, before the run is searched or where its age is not", async () => {
    const started = watchWorkers();
    const { rerender, result } = counting(undefined);
    await landed();

    expect(result.current.age).toBe(35);
    expect(result.current.lasted).toBeUndefined();
    rerender({ breaks: { cut: 3, cuts: [] } });
    await landed();
    expect(result.current.lasted).toBeUndefined();
    expect(started).toHaveLength(0);
  });

  it("stops the workers when the screen is taken down part way", async () => {
    const started = watchWorkers();
    const { breaks } = await searched();
    const { result, unmount } = counting(breaks);
    give(result, 34);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(took);
    });

    unmount();

    expect(started).toHaveLength(2);
    for (const worker of started) {
      expect(worker.terminate).toHaveBeenCalled();
      expect(worker.onmessage).toBeNull();
    }
  });

  // The card's search of the run, drawn by a screen left open on one
  // worker, and the age tried there, on one pool, as the card reads
  // them: the count at 34 is posted to the search's two workers.
  it("shares one pool with the search, counting on the search's workers and starting none of its own", async () => {
    const started = watchWorkers();
    const drawing = { ...run, count: 10 };
    const { result: drawn } = renderHook(() =>
      useFutures(accounts, earning, drawing),
    );
    act(() => {
      vi.runAllTimers();
    });
    const { futures } = drawn.current;
    const { result } = renderHook(() => {
      const pool = usePool(accounts, earning, run);
      const breaks = useBreaks(pool, { futures, plan: run.plan });
      return { breaks, tried: useLastingAt(pool, { breaks, plan: run.plan }) };
    });
    await landed();
    expect(result.current.breaks).toBeDefined();
    expect(started).toHaveLength(3);

    give({ current: result.current.tried }, 34);
    await landed();

    const tried = async (trial: Trial, future: number): Promise<boolean> =>
      Promise.resolve(lastsTried(accounts, earning, { ...run, future, trial }));
    expect(result.current.tried.lasted).toBe(
      (
        await lastingAt(result.current.breaks?.ages ?? [], 34, {
          lanes: 1,
          tried,
        })
      ).lasted,
    );
    expect(started).toHaveLength(3);
    for (const worker of started.slice(1)) {
      expect(
        worker.posted.some(({ trial }) => "age" in trial && trial.age === 34),
      ).toBe(true);
      expect(worker.terminate).not.toHaveBeenCalled();
    }
  });
});

describe("useLastingOn", () => {
  // Each test opens a page of its own, with no run kept from the last.
  beforeEach(() => {
    forget();
  });

  // As useBreaks': the £30,000 drawn £1,000 a month over three years,
  // retiring at 36, so the age is searched beside the spending; and the
  // same at 8%, a run of its own beside it.
  const run = { count: 10, plan: retiringAt(plan, 36), spread };

  const faster = { ...run, plan: { ...run.plan, rate: 0.08 } };

  // The run's ten futures, drawn on one worker by a screen left open,
  // which keeps the run.
  function drawn(over: typeof run = run): readonly Future[] {
    const { result } = renderHook(() => useFutures(accounts, schedule, over));
    act(() => {
      vi.runAllTimers();
    });
    return result.current.futures;
  }

  // Where the futures given break, searched on a pool of its own by a
  // screen then taken down, so it is kept with the run.
  async function searched(
    futures: readonly Future[],
    over: typeof run = run,
  ): Promise<Breaks | undefined> {
    const { result, unmount } = renderHook(() =>
      useBreaks(usePool(accounts, schedule, over), {
        futures,
        plan: over.plan,
      }),
    );
    await landed();
    unmount();
    return result.current;
  }

  // The counts on each share over where the run breaks, as lastingOn
  // reads them a lane at a time on the test's own thread.
  const countedOnCache = new Map<
    number,
    Awaited<ReturnType<typeof lastingOn>>
  >();
  async function countedOn(
    breaks: Breaks | undefined,
    over: typeof run = run,
  ): Promise<Awaited<ReturnType<typeof lastingOn>>> {
    const cached = countedOnCache.get(over.plan.rate);
    if (cached !== undefined) {
      return cached;
    }
    const memo = new Map<string, boolean>();
    const result = await lastingOn(breaks ?? { cut: null, cuts: [] }, {
      lanes: 1,
      tried: async (trial, future) => {
        const key = `${JSON.stringify(trial)}:${String(future)}`;
        let hasLasted = memo.get(key);
        if (hasLasted === undefined) {
          hasLasted = lastsTried(accounts, schedule, {
            ...over,
            future,
            trial,
          });
          memo.set(key, hasLasted);
        }
        return Promise.resolve(hasLasted);
      },
    });
    countedOnCache.set(over.plan.rate, result);
    return result;
  }

  // Where the run of the futures given breaks and the counts on each
  // share, read on one pool over the run given, as the card reads them,
  // rendered again with whichever the test gives next.
  function reading(
    futures: readonly Future[],
  ): RenderHookResult<
    ReturnType<typeof useLastingOn> & { readonly breaks: Breaks | undefined },
    { readonly futures: readonly Future[]; readonly over: typeof run }
  > {
    return renderHook(
      ({ futures: given, over }) => {
        const pool = usePool(accounts, schedule, over);
        const breaks = useBreaks(pool, { futures: given, plan: over.plan });
        return { breaks, ...useLastingOn(pool, { breaks }) };
      },
      { initialProps: { futures, over: run } },
    );
  }

  it("counts nothing, starting no worker, before the run is searched", async () => {
    const started = watchWorkers();
    const { result } = renderHook(() =>
      useLastingOn(usePool(accounts, schedule, run), { breaks: undefined }),
    );

    await landed();

    expect(result.current.lasting).toBeUndefined();
    expect(started).toHaveLength(0);
  });

  // The run drawn on one worker and searched on two more, the counts
  // start two of their own on a screen opened over the run searched.
  it("counts the futures on each share once the run is searched, on two workers each handed a future and a cut alone over the plan as it was, as lastingOn counts them, and keeps the counts with the run", async () => {
    const started = watchWorkers();
    const futures = drawn();
    const breaks = await searched(futures);
    const before = structuredClone(run.plan);
    const { result, unmount } = reading(futures);

    expect(result.current.breaks).toBe(breaks);
    expect(result.current.lasting).toBeUndefined();
    await landed();

    expect(result.current.lasting).toStrictEqual(await countedOn(breaks));
    const counters = started.slice(3);
    expect(counters).toHaveLength(2);
    for (const worker of counters) {
      expect(worker.posted.length).toBeGreaterThan(0);
      for (const { plan: on, trial } of worker.posted) {
        expect(Object.keys(trial)).toStrictEqual(["cut"]);
        expect(on).toStrictEqual(run.plan);
      }
    }
    expect(run.plan).toStrictEqual(before);
    unmount();
    expect(reading(futures).result.current.lasting).toStrictEqual(
      result.current.lasting,
    );
    await landed();
    expect(started).toHaveLength(5);
  });

  // The counts on each share start on two workers of their own once the
  // run is searched, and the percent is read each time a try's time has
  // passed, until the counts are in.
  it("hands over how much of the count on each share is done, in whole percent, rising as its tries land, and nothing once the counts are kept", async () => {
    watchWorkers();
    const futures = drawn();
    const breaks = await searched(futures);
    const { result } = reading(futures);
    const dones = [result.current.done];

    for (
      let step = 0;
      step < 1000 && result.current.lasting === undefined;
      step += 1
    ) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(took);
      });
      dones.push(result.current.done);
    }

    expect(dones[0]).toBe(0);
    expect(
      dones.slice(1, -1).every((done, index) => done >= (dones[index] ?? 0)),
    ).toBe(true);
    expect(dones.some((done) => done > 0 && done < 100)).toBe(true);
    expect(result.current.lasting).toStrictEqual(await countedOn(breaks));
    expect(result.current.done).toBe(0);
  });

  // The counts start on two workers of their own, and the screen is
  // handed no run while the first two tries are on their way, on the
  // same pool, so they still land.
  it("hears nothing of a dropped count's tries landing after it is dropped", async () => {
    const started = watchWorkers();
    const futures = drawn();
    const breaks = await searched(futures);
    const { rerender, result } = renderHook(
      ({ breaks: given }) =>
        useLastingOn(usePool(accounts, schedule, run), { breaks: given }),
      { initialProps: { breaks } },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(took - 1);
    });
    expect(started.slice(3).flatMap(({ posted }) => posted)).toHaveLength(2);

    rerender({ breaks: undefined });
    await landed();

    expect(result.current).toStrictEqual({ done: 0, lasting: undefined });
    for (const worker of started.slice(3)) {
      expect(worker.terminate).not.toHaveBeenCalled();
    }
  });

  // Next hides a route navigated away from rather than taking it down,
  // which clears its effects and runs them again when it is shown.
  it("counts from the start when the screen is hidden part way and shown again, and starts no worker shown again once counted", async () => {
    const started = watchWorkers();
    const futures = drawn();
    const breaks = await searched(futures);
    const mode = { current: "visible" as "hidden" | "visible" };
    const { rerender, result } = renderHook(
      () => useLastingOn(usePool(accounts, schedule, run), { breaks }),
      {
        wrapper: ({ children }) => (
          <Activity mode={mode.current}>{children}</Activity>
        ),
      },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(took);
    });
    expect(result.current.done).toBeGreaterThan(0);

    mode.current = "hidden";
    rerender();

    for (const worker of started.slice(3)) {
      expect(worker.terminate).toHaveBeenCalled();
      expect(worker.onmessage).toBeNull();
    }
    mode.current = "visible";
    rerender();
    expect(result.current.done).toBe(0);
    await landed();
    expect(result.current).toStrictEqual({
      done: 0,
      lasting: await countedOn(breaks),
    });
    expect(started).toHaveLength(7);
    mode.current = "hidden";
    rerender();
    mode.current = "visible";
    rerender();
    await landed();
    expect(result.current.lasting).toStrictEqual(await countedOn(breaks));
    expect(started).toHaveLength(7);
  });

  // Both runs drawn and searched, the screen counts the first, then is
  // handed the second, as a plan changed hands it, and the first again
  // before the second's counts are in.
  it("reads a run's counts at once when the run is handed back, dropping the counts on their way for the run it was handed in between", async () => {
    const started = watchWorkers();
    const futures = drawn();
    const others = drawn(faster);
    const breaks = await searched(futures);
    const otherBreaks = await searched(others, faster);
    const { rerender, result } = reading(futures);
    await landed();
    const lasting = result.current.lasting;
    const counted = started.length;

    rerender({ futures: others, over: faster });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(took);
    });
    rerender({ futures, over: run });

    expect(result.current.lasting).toBe(lasting);
    await landed();
    expect(started).toHaveLength(counted + 2);
    for (const worker of started.slice(counted)) {
      expect(worker.terminate).toHaveBeenCalled();
      expect(worker.onmessage).toBeNull();
    }
    rerender({ futures: others, over: faster });
    expect(result.current.breaks).toBe(otherBreaks);
    expect(result.current.lasting).toBeUndefined();
    await landed();
    expect(result.current.lasting).toStrictEqual(
      await countedOn(otherBreaks, faster),
    );
    expect(result.current.lasting).not.toStrictEqual(await countedOn(breaks));
  });

  // The counts on each share start on two workers of their own once the
  // run is searched, and 37, which leaves seven futures open, is given
  // once the first two tries are back. Every try is logged as it is
  // posted, whichever worker takes it. A worker coming free takes an
  // age's try still waiting before any try at a cut, whenever it was
  // asked; a worker an age's try frees is handed the next waiting before
  // that count asks again, so a cut is still tried one landing in three.
  // In the order asked the counts would take one landing in two.
  it("puts an age tried ahead of the counts on each share, each of its tries taken by the next worker to come free", async () => {
    watchWorkers();
    const log: Tried[] = [];
    class Logged extends Watched {
      public override postMessage(posted: Posted): void {
        if (!("futures" in posted) && "trial" in posted) {
          log.push(posted);
        }
        super.postMessage(posted);
      }
    }
    vi.stubGlobal(
      "Worker",
      vi.fn(function start() {
        return new Logged();
      }),
    );
    const futures = drawn();
    const breaks = await searched(futures);
    const { result } = renderHook(() => {
      const pool = usePool(accounts, schedule, run);
      return {
        ...useLastingOn(pool, { breaks }),
        tried: useLastingAt(pool, { breaks, plan: run.plan }),
      };
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(took);
    });
    const ages = breaks?.ages ?? [];
    const open = (age: number): number =>
      ages.filter(({ fails, holds }) => fails < age && age < holds).length;
    const given = log.length;

    act(() => {
      result.current.tried.onAge(37);
    });
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(open(37)).toBe(7);
    expect(
      log
        .slice(given)
        .slice(0, 10)
        .map(({ trial }) => ("age" in trial ? "age" : "cut")),
    ).toStrictEqual([
      "age",
      "age",
      "cut",
      "age",
      "age",
      "cut",
      "age",
      "age",
      "cut",
      "age",
    ]);
    expect(log.slice(given + 10).every(({ trial }) => "cut" in trial)).toBe(
      true,
    );
    expect(result.current.tried.lasted).toBeDefined();
    expect(result.current.lasting).toStrictEqual(await countedOn(breaks));
  });
});

describe("useSensitivity", () => {
  beforeEach(() => {
    forget();
  });

  const run = { count: 10, plan: retiringAt(plan, 36), spread };
  const faster = { ...run, plan: { ...run.plan, rate: 0.08 } };

  function drawAll(over = run): readonly Future[] {
    const view = renderHook(() => useFutures(accounts, schedule, over));
    act(() => {
      vi.runAllTimers();
    });
    const { futures } = view.result.current;
    view.unmount();
    return futures;
  }

  async function prepared(
    futures: readonly Future[],
    over = run,
  ): Promise<{
    readonly breaks: Breaks;
    readonly lasting: Awaited<ReturnType<typeof lastingOn>>;
  }> {
    const { result, unmount } = renderHook(() => {
      const pool = usePool(accounts, schedule, over);
      const breaks = useBreaks(pool, { futures, plan: over.plan });
      const { lasting } = useLastingOn(pool, { breaks });
      return { breaks, lasting };
    });
    await landed();
    const { breaks, lasting } = result.current;
    unmount();
    if (breaks === undefined || lasting === undefined) {
      throw new Error("Expected breaks and lasting to complete");
    }
    return { breaks, lasting };
  }

  const sensitivityCache = new Map<number, Sensitivity>();
  async function expectedSensitivity(
    futures: readonly Future[],
    {
      breaks,
      lasting,
    }: {
      readonly breaks: Breaks;
      readonly lasting: Awaited<ReturnType<typeof lastingOn>>;
    },
    over = run,
  ): Promise<Sensitivity> {
    const cached = sensitivityCache.get(over.plan.rate);
    if (cached !== undefined) {
      return cached;
    }
    const memo = new Map<string, boolean>();
    const result = await sensitivityIn(
      futures,
      { accounts, breaks, lasting, plan: over.plan, schedule },
      {
        lanes: 1,
        triedBatch: async (trial, indices) =>
          Promise.resolve(
            indices.map((future) => {
              const key = `${JSON.stringify(trial)}:${String(future)}`;
              let hasLasted = memo.get(key);
              if (hasLasted === undefined) {
                hasLasted = lastsTried(accounts, schedule, {
                  ...over,
                  future,
                  trial,
                });
                memo.set(key, hasLasted);
              }
              return hasLasted;
            }),
          ),
      },
    );
    sensitivityCache.set(over.plan.rate, result);
    return result;
  }

  it("waits with no workers started while breaks or lasting are missing", async () => {
    const started = watchWorkers();
    const futures = drawAll();
    const afterDraw = started.length;
    const { result: noBreaks } = renderHook(() =>
      useSensitivity(usePool(accounts, schedule, run), {
        accounts,
        breaks: undefined,
        plan: run.plan,
        schedule,
      }),
    );

    expect(noBreaks.current).toStrictEqual({
      done: 0,
      isCounting: false,
      sensitivity: undefined,
    });
    expect(started).toHaveLength(afterDraw);

    // Search breaks alone (no lasting counted yet): useSensitivity waits
    // with isCounting: false and starts no workers.
    const { result: breaksView, unmount: unmountBreaks } = renderHook(() =>
      useBreaks(usePool(accounts, schedule, run), { futures, plan: run.plan }),
    );
    await landed();
    const breaks = breaksView.current;
    unmountBreaks();
    const afterBreaks = started.length;
    const { result: noLasting } = renderHook(() =>
      useSensitivity(usePool(accounts, schedule, run), {
        accounts,
        breaks,
        plan: run.plan,
        schedule,
      }),
    );

    expect(noLasting.current).toStrictEqual({
      done: 0,
      isCounting: false,
      sensitivity: undefined,
    });
    expect(started).toHaveLength(afterBreaks);
  });

  it("computes batched sensitivity with rising progress, caches on Kept across hide/show, and keeps sibling runs distinct", async () => {
    const started = watchWorkers();
    const futures = drawAll();
    const others = drawAll(faster);
    const ready = await prepared(futures);
    const otherReady = await prepared(others, faster);
    const mode = { current: "visible" as "hidden" | "visible" };
    const { rerender, result } = renderHook(
      ({ over, pair }) =>
        useSensitivity(usePool(accounts, schedule, over), {
          accounts,
          breaks: pair.breaks,
          plan: over.plan,
          schedule,
        }),
      {
        initialProps: { over: run, pair: ready },
        wrapper: ({ children }) => (
          <Activity mode={mode.current}>{children}</Activity>
        ),
      },
    );
    expect(result.current.isCounting).toBe(true);
    const dones = [result.current.done];

    for (
      let step = 0;
      step < 200 && result.current.sensitivity === undefined;
      step += 1
    ) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(took);
      });
      dones.push(result.current.done);
    }

    const expected = await expectedSensitivity(futures, ready);
    expect(dones[0]).toBe(0);
    expect(dones.some((done) => done > 0 && done < 100)).toBe(true);
    expect(result.current).toStrictEqual({
      done: 0,
      isCounting: false,
      sensitivity: expected,
    });
    expect(started.some(({ batches }) => batches.length > 0)).toBe(true);

    // Hide and show again: instant cache hit, zero new workers started.
    const beforeHide = started.length;
    mode.current = "hidden";
    rerender({ over: run, pair: ready });
    mode.current = "visible";
    rerender({ over: run, pair: ready });
    await landed();
    expect(result.current).toStrictEqual({
      done: 0,
      isCounting: false,
      sensitivity: expected,
    });
    expect(started).toHaveLength(beforeHide);

    // Switch to a second kept run: computes independently and preserves
    // the first run's cached entry when switching back.
    rerender({ over: faster, pair: otherReady });
    await landed();
    expect(result.current.sensitivity).toStrictEqual(
      await expectedSensitivity(others, otherReady, faster),
    );
    const beforeReturn = started.length;
    rerender({ over: run, pair: ready });
    expect(result.current).toStrictEqual({
      done: 0,
      isCounting: false,
      sensitivity: expected,
    });
    expect(started).toHaveLength(beforeReturn);
  });

  // Two screens read the same run, the second's worker taking 60s over
  // the slice the first draws in 150ms. Even when the second screen's
  // late handOver replaces Kept.futures mid-computation or after
  // completion, useSensitivity (keyed by breaks) neither cancels,
  // restarts, nor loses its cached result.
  it("keeps computing and stays cached when another screen hands over a new futures reference", async () => {
    const started = watchWorkers();
    const watching = globalThis.Worker;
    class SlowWorker extends FuturesWorker {
      protected override readonly took = 60_000;
    }
    renderHook(() => useFutures(accounts, schedule, run));
    vi.stubGlobal(
      "Worker",
      vi.fn(function start() {
        return new SlowWorker();
      }),
    );
    renderHook(() => useFutures(accounts, schedule, run));
    vi.stubGlobal("Worker", watching);
    act(() => {
      vi.advanceTimersByTime(took);
    });
    const { result } = renderHook(() => {
      const { futures } = useFutures(accounts, schedule, run);
      const pool = usePool(accounts, schedule, run);
      const breaks = useBreaks(pool, { futures, plan: run.plan });
      const { lasting } = useLastingOn(pool, { breaks });
      const sensitivity = useSensitivity(pool, {
        accounts,
        breaks,
        plan: run.plan,
        schedule,
      });
      return { breaks, futures, lasting, sensitivity };
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    const firstFutures = result.current.futures;
    const computed = result.current.sensitivity.sensitivity;
    const workersBeforeLateHandOver = started.length;
    expect(computed).toBeDefined();

    // Advance past 60s so the second screen's slow slice lands and replaces
    // Kept.futures with a new array reference.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(result.current.futures).not.toBe(firstFutures);
    expect(result.current.sensitivity.sensitivity).toBe(computed);
    expect(started).toHaveLength(workersBeforeLateHandOver);
  });

  it("cancels in-flight batches cleanly when dropped mid-run and ignores late completions or evicted runs", async () => {
    const started = watchWorkers();
    const futures = drawAll();
    const ready = await prepared(futures);
    const before = started.length;
    const { rerender, result } = renderHook<
      ReturnType<typeof useSensitivity>,
      { readonly breaks: Breaks | undefined }
    >(
      ({ breaks }) =>
        useSensitivity(usePool(accounts, schedule, run), {
          accounts,
          breaks,
          plan: run.plan,
          schedule,
        }),
      { initialProps: { breaks: ready.breaks } },
    );

    // Advance just before the first batches land (so some batches are in-flight
    // and others queued); dropping cancels queued batches and ignores the
    // in-flight reply when it settles.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(took - 1);
    });
    expect(
      started.slice(before).flatMap(({ batches }) => batches),
    ).toHaveLength(2);

    rerender({ breaks: undefined });
    await landed();
    expect(result.current).toStrictEqual({
      done: 0,
      isCounting: false,
      sensitivity: undefined,
    });

    // Also drop right before the final batch resolves so sensitivityIn's
    // .then() runs with isCurrent === false and leaves cache unwritten.
    rerender({ breaks: ready.breaks });
    for (let step = 0; step < 200 && result.current.done < 80; step += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(took);
      });
    }
    rerender({ breaks: undefined });
    await landed();
    expect(result.current).toStrictEqual({
      done: 0,
      isCounting: false,
      sensitivity: undefined,
    });

    // Evicting Kept before the final batch lands skips writing sensitivity.
    rerender({ breaks: ready.breaks });
    for (let step = 0; step < 200 && result.current.done < 80; step += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(took);
      });
    }
    forget();
    await landed();
    expect(result.current.sensitivity).toBeUndefined();
  });

  it("drops post-cancellation triedBatch requests without posting to workers and guards deferred hand on stop", async () => {
    const started = watchWorkers();
    const { result } = renderHook(() => usePool(accounts, schedule, run));
    const q = result.current.queue();
    q.drop();

    let isSettled = false;
    void q.triedBatch({ rate: 0.01 }, [0, 1]).then(() => {
      isSettled = true;
    });
    await landed();

    expect(started).toHaveLength(0);
    expect(isSettled).toBe(false);

    // Stopping the pool in a microtask after an ahead try settles in front
    // of a non-ahead batch skips the deferred hand(worker).
    const ahead = result.current.queue({ isAhead: true });
    const bg = result.current.queue();
    let isBatchSettled = false;
    const firstAhead = ahead.tried({ age: 37 }, 0);
    const secondAhead = ahead.tried({ age: 37 }, 1);
    void bg.triedBatch({ rate: 0.01 }, [0, 1]).then(() => {
      isBatchSettled = true;
    });
    void firstAhead.then(() => {
      result.current.stop();
    });
    void secondAhead;
    await landed();

    expect(isBatchSettled).toBe(false);

    // An ahead batch does not trigger the non-ahead batch deferral path.
    const aheadBatch = result.current.queue({ isAhead: true });
    const single1 = aheadBatch.tried({ age: 37 }, 0);
    const single2 = aheadBatch.tried({ age: 37 }, 1);
    const batch = aheadBatch.triedBatch({ rate: 0.01 }, [0]);
    await landed();
    expect(await single1).toBeTypeOf("boolean");
    expect(await single2).toBeTypeOf("boolean");
    expect(await batch).toHaveLength(1);
  });

  it("lets all open interactive retirement age tries preempt queued sensitivity batches on 2 cores and 1 core", async () => {
    for (const cores of [2, 1]) {
      forget();
      vi.spyOn(navigator, "hardwareConcurrency", "get").mockReturnValue(cores);
      watchWorkers();
      const log: ("age" | "batch")[] = [];
      class Logged extends Watched {
        public override postMessage(posted: Posted): void {
          if ("futures" in posted) {
            log.push("batch");
          } else if ("trial" in posted && "age" in posted.trial) {
            log.push("age");
          }
          super.postMessage(posted);
        }
      }
      vi.stubGlobal(
        "Worker",
        vi.fn(function start() {
          return new Logged();
        }),
      );
      const futures = drawAll();
      const ready = await prepared(futures);
      const openAges = (ready.breaks.ages ?? []).filter(
        ({ fails, holds }) => fails < 37 && 37 < holds,
      ).length;
      const { result, unmount } = renderHook(() => {
        const pool = usePool(accounts, schedule, run);
        return {
          sensitivity: useSensitivity(pool, {
            accounts,
            breaks: ready.breaks,
            plan: run.plan,
            schedule,
          }),
          tried: useLastingAt(pool, { breaks: ready.breaks, plan: run.plan }),
        };
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(took - 1);
      });
      const at = log.length;

      act(() => {
        result.current.tried.onAge(37);
      });
      await landed();

      expect(openAges).toBe(7);
      expect(log.slice(at, at + openAges)).toStrictEqual(
        Array.from({ length: openAges }, () => "age"),
      );
      expect(log.slice(at + openAges).every((kind) => kind === "batch")).toBe(
        true,
      );
      expect(result.current.tried.lasted).toBeDefined();
      expect(result.current.sensitivity.sensitivity).toStrictEqual(
        await expectedSensitivity(futures, ready),
      );
      unmount();
    }
  });
});
