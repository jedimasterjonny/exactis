// @vitest-environment node
import { Timestamp } from "@google-cloud/firestore";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { inMemory } from "./memory.fixture";

const memory = inMemory();
const { close, db, empty, ready } = memory;

describe("in-memory Firestore and GCS fixture invariants", () => {
  beforeAll(ready);
  beforeEach(empty);
  afterAll(close);

  it("rejects invalid Firestore document IDs", () => {
    const col = db.scenarios.collection("branches");

    for (const bad of [
      "",
      ".",
      "..",
      "a/b",
      "__reserved__",
      "x".repeat(1501),
    ]) {
      expect(() => col.doc(bad)).toThrow("Invalid Firestore document ID");
    }
  });

  it("rejects undefined values, nested arrays, unsupported types, and documents over 1 MiB", async () => {
    const ref = db.scenarios.collection("branches").doc("valid");

    await expect(
      db.scenarios.runTransaction(async (tx) => {
        await Promise.resolve();
        tx.create(ref, { bad: undefined });
      }),
    ).rejects.toThrow("Firestore does not accept undefined property values");

    await expect(
      db.scenarios.runTransaction(async (tx) => {
        await Promise.resolve();
        tx.create(ref, { matrix: [[1, 2]] });
      }),
    ).rejects.toThrow("Firestore does not support nested arrays");

    await expect(
      db.scenarios.runTransaction(async (tx) => {
        await Promise.resolve();
        tx.create(ref, { fn: () => 1 });
      }),
    ).rejects.toThrow("Unsupported Firestore value type: function");

    await expect(
      db.scenarios.runTransaction(async (tx) => {
        await Promise.resolve();
        tx.create(ref, { huge: new Uint8Array(1_048_577) });
      }),
    ).rejects.toThrow("Document exceeds Firestore 1 MiB limit");

    // Plain valid values (arrays of primitives, nested objects, booleans, null, Timestamps) pass.
    await db.scenarios.runTransaction(async (tx) => {
      await Promise.resolve();
      tx.create(ref, {
        at: Timestamp.fromDate(new Date("2026-09-15T12:00:00Z")),
        flag: true,
        items: ["a", 1],
        nested: { empty: null },
      });
    });
    const snap = await ref.get();
    expect(snap.isPresent).toBe(true);
    expect(snap.data()).toMatchObject({
      flag: true,
      items: ["a", 1],
      nested: { empty: null },
    });
  });

  it("enforces transaction read-before-write, duplicate create, missing update, unknown query, and inequality-first orderBy", async () => {
    const col = db.scenarios.collection("items");
    const ref = col.doc("one");

    await expect(
      db.scenarios.runTransaction(async (tx) => {
        tx.create(ref, { n: 1 });
        await tx.getDoc(ref);
      }),
    ).rejects.toThrow(
      "Firestore transactions require all reads to be executed before all writes",
    );

    await expect(
      db.scenarios.runTransaction(async (tx) => {
        tx.create(ref, { n: 1 });
        tx.create(ref, { n: 2 });
        await Promise.resolve();
      }),
    ).rejects.toThrow("Document already exists");

    await expect(
      db.scenarios.runTransaction(async (tx) => {
        await Promise.resolve();
        tx.update(ref, { n: 2 });
      }),
    ).rejects.toThrow("No document to update");

    const foreignQuery = db.household.collection("household_versions").limit(1);
    await expect(
      db.scenarios.runTransaction(async (tx) => tx.getQuery(foreignQuery)),
    ).rejects.toThrow("Unknown query");

    await expect(
      col
        .where("savedAt", "<=", Timestamp.fromDate(new Date()))
        .orderBy("version", "desc")
        .get(),
    ).rejects.toThrow("Inequality filter on savedAt must match first orderBy");

    // Covers subcollection filtering and multi-type tie-breaking comparisons.
    await db.scenarios.runTransaction(async (tx) => {
      await Promise.resolve();
      tx.create(col.doc("a"), { label: "b", rank: 1, tag: null });
      tx.create(col.doc("b"), { label: "a", rank: 1, tag: "x" });
      tx.create(col.doc("a").collection("sub").doc("child"), {
        label: "c",
        rank: 0,
      });
    });
    const ordered = await col
      .orderBy("rank", "asc")
      .orderBy("label", "asc")
      .get();
    expect(ordered.docs.map((doc) => doc.id)).toStrictEqual(["b", "a"]);
    const tied = await col.orderBy("rank", "asc").get();
    expect(tied.docs).toHaveLength(2);
    const nulls = await col.where("tag", "==", null).get();
    expect(nulls.docs.map((doc) => doc.id)).toStrictEqual(["a"]);
  });

  it("enforces append-only WORM on the household database and preconditions on GCS", async () => {
    const ref = db.household.collection("household_versions").doc("0000000001");
    await db.household.runTransaction(async (tx) => {
      await Promise.resolve();
      tx.create(ref, { version: 1 });
    });

    await expect(ref.delete()).rejects.toThrow("Permission denied");
    await expect(db.household.recursiveDelete(ref)).rejects.toThrow(
      "Permission denied",
    );
    await expect(
      db.household.runTransaction(async (tx) => {
        await Promise.resolve();
        tx.update(ref, { version: 2 });
      }),
    ).rejects.toThrow("Permission denied");
    await expect(
      db.household.runTransaction(async (tx) => {
        await Promise.resolve();
        tx.delete(ref);
      }),
    ).rejects.toThrow("Permission denied");

    const file = db.portfolioBucket.file("portfolio/0000000001-u.portfolio");
    await file.save(Buffer.from([1, 2]), db.portfolioSaveOptions);
    await expect(
      file.save(Buffer.from([3, 4]), db.portfolioSaveOptions),
    ).rejects.toThrow("Precondition failed");

    await expect(
      db.portfolioBucket
        .file("portfolio/0000000001-u.portfolio", { generation: "999" })
        .download(),
    ).rejects.toThrow("No such object");
    await expect(
      db.portfolioBucket.file("portfolio/missing.portfolio").download(),
    ).rejects.toThrow("No such object");

    memory.seedPortfolio([
      { content: new Uint8Array([9]), fileName: "plan.portfolio", version: 1 },
    ]);
    memory.clearPortfolios();
    expect((await ref.get()).isPresent).toBe(true);
    const missingPortfolio = await db.household
      .collection("portfolio_versions")
      .doc("0000000001")
      .get();
    expect(missingPortfolio.isPresent).toBe(false);
    expect(missingPortfolio.data()).toBeUndefined();
  });
});
