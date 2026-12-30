import type { Mock } from "vitest";

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Answer } from "@/lib/answer";

import { toast } from "@/components/kit/toast";
import { refused, saved } from "@/lib/answer";

import { useRemover } from "./use-remover";

// A record of the shape every doomed one is: carrying the id the store is
// sent, with whatever the toast is to describe it by beside it.
interface Doomed {
  readonly id: number;
  readonly name: string;
}

type Store = (id: number) => Promise<Answer<undefined>>;

const doomed: Doomed = { id: 6, name: "Lifetime ISA" };

describe("useRemover", () => {
  // The toast is the hook's one output that is not the doomed record, and a
  // manager mounted for a hook with no tree of its own would be a Toaster
  // rendered to read one call. The organisms mount it and read the toast
  // as a dialog; here the call is the assertion.
  beforeEach(() => {
    vi.spyOn(toast, "add").mockImplementation(() => "");
  });

  it("holds nothing until it is asked, and drops the question on cancel", () => {
    const store = vi.fn<Store>();
    const { result } = renderHook(() =>
      useRemover<Doomed>({
        describe: (record) => record.name,
        noun: "Account",
        remove: store,
      }),
    );

    expect(result.current.doomed).toBeNull();

    act(() => {
      result.current.ask(doomed);
    });

    expect(result.current.doomed).toStrictEqual(doomed);
    expect(result.current.questionOf(doomed).isBusy).toBe(false);

    act(() => {
      result.current.questionOf(doomed).onCancel();
    });

    expect(result.current.doomed).toBeNull();
    expect(store).not.toHaveBeenCalled();
  });

  // The confirm dialog asks after the record in the words the toast
  // describes it in, and its answers are the remover's own.
  it("hands the confirm dialog its question and its two answers", async () => {
    const store = vi.fn<Store>();
    // The store's answer is held back, so the deletion can be seen in
    // flight, and given before the test ends, since a transition left
    // waiting holds every later one with it.
    const { promise, resolve: answer } =
      Promise.withResolvers<Answer<undefined>>();
    store.mockReturnValue(promise);
    const { result } = renderHook(() =>
      useRemover<Doomed>({
        describe: (record) => record.name,
        noun: "Account",
        remove: store,
      }),
    );

    act(() => {
      result.current.ask(doomed);
    });

    expect(result.current.questionOf(doomed)).toMatchObject({
      isBusy: false,
      title: "Delete Lifetime ISA?",
    });

    act(() => {
      result.current.questionOf(doomed).onCancel();
    });

    expect(result.current.doomed).toBeNull();

    act(() => {
      result.current.ask(doomed);
    });
    act(() => {
      result.current.questionOf(doomed).onConfirm();
    });

    expect(store).toHaveBeenCalledExactlyOnceWith(6);
    expect(result.current.questionOf(doomed).isBusy).toBe(true);

    answer(saved(undefined));

    await waitFor(() => {
      expect(result.current.doomed).toBeNull();
    });
  });

  // The caller is told once the record has gone, and not while the
  // deletion is on its way.
  it("holds a deletion in flight, then closes, reports it deleted and tells the caller", async () => {
    const store = vi.fn<Store>();
    const onRemoved = vi.fn<() => void>();
    // The store's answer is held back, so the deletion can be seen in
    // flight.
    const { promise, resolve: answer } =
      Promise.withResolvers<Answer<undefined>>();
    store.mockReturnValue(promise);
    const { result } = renderHook(() =>
      useRemover<Doomed>({
        describe: (record) => record.name,
        noun: "Account",
        onRemoved,
        remove: store,
      }),
    );

    act(() => {
      result.current.ask(doomed);
    });
    act(() => {
      result.current.questionOf(doomed).onConfirm();
    });

    expect(store).toHaveBeenCalledExactlyOnceWith(6);
    expect(result.current.questionOf(doomed).isBusy).toBe(true);
    expect(result.current.doomed).not.toBeNull();
    expect(toast.add).not.toHaveBeenCalled();
    expect(onRemoved).not.toHaveBeenCalled();

    answer(saved(undefined));

    await waitFor(() => {
      expect(result.current.doomed).toBeNull();
    });
    expect(result.current.questionOf(doomed).isBusy).toBe(false);
    expect(onRemoved).toHaveBeenCalledOnce();
    expect(toast.add).toHaveBeenCalledExactlyOnceWith({
      description: "Lifetime ISA",
      title: "Account deleted",
      type: "success",
    });
  });

  // A refused deletion leaves the question open and free to confirm
  // again, and reports the refusal in its words rather than throwing it
  // to the route; a deletion that fails outright is reported the same
  // way.
  it.each([
    [
      "refused",
      (store: Mock<Store>): void => {
        store.mockResolvedValue(refused("No income line was written"));
      },
    ],
    [
      "failed",
      (store: Mock<Store>): void => {
        store.mockRejectedValue(new Error("No income line was written"));
      },
    ],
  ] as const)("keeps a %s deletion open and says why", async (_how, answer) => {
    const store = vi.fn<Store>();
    answer(store);
    const { result } = renderHook(() =>
      useRemover<Doomed>({
        describe: (record) => record.name,
        noun: "Income line",
        remove: store,
      }),
    );

    act(() => {
      result.current.ask(doomed);
    });
    act(() => {
      result.current.questionOf(doomed).onConfirm();
    });

    await waitFor(() => {
      expect(result.current.questionOf(doomed).isBusy).toBe(false);
    });
    expect(result.current.doomed).toStrictEqual(doomed);
    expect(toast.add).toHaveBeenCalledExactlyOnceWith({
      description: "No income line was written",
      title: "Income line not deleted",
      type: "error",
    });
  });
});
