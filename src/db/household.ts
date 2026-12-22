import { Timestamp } from "@google-cloud/firestore";
import { randomUUID } from "node:crypto";

import type { Kept } from "@/data/household";
import type { Month } from "@/data/schedule";
import type { Database, FirestoreCollection, FirestoreDb } from "@/db/client";
import type { DecisionKind } from "@/db/schema";

import { stamped } from "@/data/shapes";
import { queried } from "@/db/queried";
import {
  branchId,
  collections,
  compressHousehold,
  decompressHousehold,
  householdMetadata,
  householdVersionDoc,
  monotonicTimestamp,
  monthCode,
  nextCloseStarts,
  pad10,
  portfolioVersionDoc,
  scenarioBranchDoc,
  scenarioVersionDoc,
} from "@/db/schema";
import { Refusal } from "@/lib/answer";
import { monthsBetween } from "@/lib/months";

// A decision kept on a scenario: which it was, the reason given for it,
// or null where none was, and when it was kept.
export interface Decided {
  readonly decision: DecisionKind;
  readonly reason: null | string;
  readonly savedAt: Date;
}

// A scenario kept, as the list of them reads its latest version: its
// name, the decision it carries, or null for one still open, and when
// it was saved.
export interface Listed {
  readonly decision: Decided["decision"] | null;
  readonly name: string;
  readonly savedAt: Date;
}

// What a save read: the branch, and the version of it, nought where
// nothing was kept there yet.
export interface Read {
  readonly scenario: string;
  readonly version: number;
}

// A version the store has kept: its number, and the household as the
// store holds it, which is for the model to read and hold to its rules
// rather than for the store to vouch for; and, read at either end of a
// branch, the decision it carries, where it is one.
export interface Version {
  readonly decided?: Decided;
  readonly household: unknown;
  readonly version: number;
}

interface PreparedPayload {
  readonly closedMonth: null | number;
  readonly householdGz: Uint8Array<ArrayBuffer>;
  readonly nextId: number;
  readonly rateSet: null | string;
}

// Keeps a decision on a scenario as the version after the one read: that
// version copied whole as raw gzipped bytes (preserving whatever shape it
// was stored with) and the decision and reason set on the copy. Refuses
// when the scenario moved or was dropped since it was read. The household
// takes no decision; asking it to is a bug, so it fails here before the
// store is asked.
export async function decideScenario(
  db: Database,
  { scenario, version }: Read,
  { decision, reason }: Omit<Decided, "savedAt">,
): Promise<void> {
  if (scenario === "") {
    throw new Error("The household takes no decision");
  }
  const didDecide = await queried(
    "household.decideScenario",
    db.scenarios.runTransaction(async (tx) => {
      const branchRef = db.scenarios
        .collection(collections.branches)
        .doc(branchId(scenario));
      const branchSnap = await tx.getDoc(branchRef);
      if (!branchSnap.isPresent) {
        return false;
      }
      const branch = scenarioBranchDoc.parse(branchSnap.data());
      if (branch.latestVersion !== version) {
        return false;
      }
      const versionsCol = scenarioVersions(db.scenarios, branch.streamId);
      const prevSnap = await tx.getDoc(versionsCol.doc(pad10(version)));
      const prev = scenarioVersionDoc.parse(prevSnap.data());
      const nextVersion = version + 1;
      const savedAt = monotonicTimestamp(new Date(), branch.latestSavedAt);
      tx.update(branchRef, {
        latestDecision: decision,
        latestSavedAt: savedAt,
        latestVersion: nextVersion,
      });
      tx.create(versionsCol.doc(pad10(nextVersion)), {
        closedMonth: prev.closedMonth,
        decision,
        householdGz: prev.householdGz,
        rateSet: prev.rateSet,
        reason,
        savedAt,
        scenario,
        version: nextVersion,
      });
      return true;
    }),
  );
  if (!didDecide) {
    throw new Refusal(
      "The scenario changed while this was being decided, so nothing was",
    );
  }
}

// Drops every version of a scenario, its decisions with them, by atomically
// detaching its branch pointer into a tombstone and then recursively
// deleting the detached stream so same-name recreation cannot race with
// cleanup and deletion is immune to Firestore's 500-write batch cap. The
// household is never dropped; asking to is a bug.
export async function dropScenario(db: Database, name: string): Promise<void> {
  if (name === "") {
    throw new Error("The household is never dropped");
  }
  const streamId = await queried(
    "household.dropScenario",
    db.scenarios.runTransaction(async (tx) => {
      const branchRef = db.scenarios
        .collection(collections.branches)
        .doc(branchId(name));
      const branchSnap = await tx.getDoc(branchRef);
      if (!branchSnap.isPresent) {
        return null;
      }
      const branch = scenarioBranchDoc.parse(branchSnap.data());
      tx.delete(branchRef);
      tx.create(
        db.scenarios.collection(collections.tombstones).doc(branch.streamId),
        { deletedAt: Timestamp.fromDate(new Date()) },
      );
      return branch.streamId;
    }),
  );
  if (streamId === null) {
    return;
  }
  await queried(
    "household.dropScenario.versions",
    db.scenarios.recursiveDelete(
      db.scenarios.collection(collections.streams).doc(streamId),
    ),
  );
  await queried(
    "household.dropScenario.tombstone",
    db.scenarios.collection(collections.tombstones).doc(streamId).delete(),
  );
}

// Keeps the household as the version after the one the save read on its
// branch, stamped with the shape it is kept in. On the household branch
// (`""`), runs a phantom-safe append-only `(default)` transaction that
// optionally gates atomically on `portfolio_versions` still standing at
// `portfolioVersion`. On a scenario branch, updates `branches/{branchId}`
// and creates the next version under its `streamId`.
export async function keepAfter(
  db: Database,
  read: Read & { readonly portfolioVersion?: number },
  household: Kept,
): Promise<void> {
  const kept = stamped(household);
  const payload = {
    householdGz: compressHousehold(kept),
    ...householdMetadata(kept),
  };
  const didWrite =
    read.scenario === ""
      ? await writeHouseholdAfter(db.household, read, payload)
      : await writeScenarioAfter(db.scenarios, read, payload);
  if (!didWrite) {
    throw new Refusal(
      "The household changed while this was being saved, so nothing was",
    );
  }
}

// Each scenario kept, the household not among them, in order of name,
// as its latest version stands: the name, the decision that version
// carries, or null for a scenario still open, and when it was saved.
export async function listScenarios(db: Database): Promise<readonly Listed[]> {
  const snap = await queried(
    "household.listScenarios",
    db.scenarios.collection(collections.branches).orderBy("name", "asc").get(),
  );
  return snap.docs.map((doc) => {
    const parsed = scenarioBranchDoc.parse(doc.data());
    return {
      decision: parsed.latestDecision,
      name: parsed.name,
      savedAt: parsed.latestSavedAt.toDate(),
    };
  });
}

// The version of the branch the CMA-derived rates stood at by the moment
// given, and when it was saved: the last one saved by then that ran on
// them, or the first one to where none by then did. A scenario with no
// version saved by the moment did not exist then, so the household's
// version as of it is read in its place.
export async function readAsOf(
  db: Database,
  scenario: string,
  at: Date,
): Promise<null | (Version & { readonly savedAt: Date })> {
  const target = await versionCollectionOf(db, scenario);
  if (target === null) {
    return readAsOf(db, "", at);
  }
  const atTimestamp = Timestamp.fromDate(at);
  const keptSnap = await queried(
    "household.readAsOf",
    target
      .where("rateSet", "==", "cma")
      .where("savedAt", "<=", atTimestamp)
      .orderBy("savedAt", "desc")
      .orderBy("version", "desc")
      .limit(1)
      .get(),
  );
  const [keptDoc] = keptSnap.docs;
  if (keptDoc !== undefined) {
    return parseDatedVersion(scenario, keptDoc.data());
  }
  if (scenario !== "") {
    const sinceSnap = await queried(
      "household.readAsOf.since",
      target.where("savedAt", "<=", atTimestamp).limit(1).get(),
    );
    if (sinceSnap.docs.length === 0) {
      return readAsOf(db, "", at);
    }
  }
  const firstSnap = await queried(
    "household.readAsOf.first",
    target
      .where("rateSet", "==", "cma")
      .orderBy("version", "asc")
      .limit(1)
      .get(),
  );
  const [firstDoc] = firstSnap.docs;
  return firstDoc === undefined
    ? null
    : parseDatedVersion(scenario, firstDoc.data());
}

// The version the close of a month kept on the branch (the first of the
// latest unbroken run holding that close), or null where no version holds
// it. Looked up in O(1) via the branch's carried-forward `closeStarts` map.
export async function readClosed(
  db: Database,
  scenario: string,
  month: Month,
): Promise<null | Version> {
  const key = String(monthCode(month));
  if (scenario === "") {
    const latestSnap = await queried(
      "household.readClosed.head",
      db.household
        .collection(collections.householdVersions)
        .orderBy("version", "desc")
        .limit(1)
        .get(),
    );
    const [latestDoc] = latestSnap.docs;
    if (latestDoc === undefined) {
      return null;
    }
    const latest = householdVersionDoc.parse(latestDoc.data());
    const startVersion = latest.closeStarts[key];
    if (startVersion === undefined) {
      return null;
    }
    if (startVersion === latest.version) {
      return {
        household: decompressHousehold(latest.householdGz),
        version: latest.version,
      };
    }
    const snap = await queried(
      "household.readClosed.version",
      db.household
        .collection(collections.householdVersions)
        .doc(pad10(startVersion))
        .get(),
    );
    const found = householdVersionDoc.parse(snap.data());
    return {
      household: decompressHousehold(found.householdGz),
      version: found.version,
    };
  }
  const branchSnap = await queried(
    "household.readClosed.branch",
    db.scenarios.collection(collections.branches).doc(branchId(scenario)).get(),
  );
  if (!branchSnap.isPresent) {
    return null;
  }
  const branch = scenarioBranchDoc.parse(branchSnap.data());
  const startVersion = branch.closeStarts[key];
  if (startVersion === undefined) {
    return null;
  }
  const snap = await queried(
    "household.readClosed.version",
    scenarioVersions(db.scenarios, branch.streamId)
      .doc(pad10(startVersion))
      .get(),
  );
  const found = scenarioVersionDoc.parse(snap.data());
  return {
    household: decompressHousehold(found.householdGz),
    version: found.version,
  };
}

// The versions the closes of the months from one to another kept on the
// branch, both ends inclusive, oldest month first, using `closeStarts` and
// a single batched `getAll` read when any months match.
export async function readCloses(
  db: Database,
  scenario: string,
  { from, to }: { readonly from: Month; readonly to: Month },
): Promise<readonly (Version & { readonly month: Month })[]> {
  const head = await readCloseStartsHead(db, scenario);
  if (head === null) {
    return [];
  }
  const span = Array.from(
    { length: monthsBetween(from, to) + 1 },
    (_, offset) => ({
      month: (from.month + offset) % 12,
      year: from.year + Math.floor((from.month + offset) / 12),
    }),
  );
  const picked = span.flatMap((month) => {
    const version = head.closeStarts[String(monthCode(month))];
    return version === undefined ? [] : [{ month, version }];
  });
  if (picked.length === 0) {
    return [];
  }
  const snaps = await queried(
    "household.readCloses.versions",
    head.targetDb.getAll(
      ...picked.map(({ version }) => head.versionsCol.doc(pad10(version))),
    ),
  );
  const kept = new Map(
    snaps.map((snap) => {
      const parsed = parseDatedVersion(scenario, snap.data());
      return [parsed.version, parsed.household] as const;
    }),
  );
  return picked.map((each) => ({ ...each, household: kept.get(each.version) }));
}

// The first version kept on the branch, or null before anything is.
export async function readFirst(
  db: Database,
  scenario: string,
): Promise<null | Version> {
  return readEnd(db, scenario, "asc");
}

// The highest next id any branch's latest version holds, the household's
// and every scenario's, decided or not, or nought where nothing is kept.
export async function readHighestNext(db: Database): Promise<number> {
  const [householdSnap, scenarioSnap] = await Promise.all([
    queried(
      "household.readHighestNext.household",
      db.household
        .collection(collections.householdVersions)
        .orderBy("version", "desc")
        .limit(1)
        .get(),
    ),
    queried(
      "household.readHighestNext.scenarios",
      db.scenarios
        .collection(collections.branches)
        .orderBy("latestNext", "desc")
        .limit(1)
        .get(),
    ),
  ]);
  const [householdDoc] = householdSnap.docs;
  const [scenarioDoc] = scenarioSnap.docs;
  const householdNext =
    householdDoc === undefined
      ? 0
      : householdVersionDoc.parse(householdDoc.data()).nextId;
  const scenarioNext =
    scenarioDoc === undefined
      ? 0
      : scenarioBranchDoc.parse(scenarioDoc.data()).latestNext;
  return Math.max(householdNext, scenarioNext);
}

// The latest version kept on the branch, or null before anything is.
export async function readLatest(
  db: Database,
  scenario: string,
): Promise<null | Version> {
  return readEnd(db, scenario, "desc");
}

function parseDatedVersion(
  scenario: string,
  data: Record<string, unknown> | undefined,
): Version & { readonly savedAt: Date } {
  if (scenario === "") {
    const parsed = householdVersionDoc.parse(data);
    return {
      household: decompressHousehold(parsed.householdGz),
      savedAt: parsed.savedAt.toDate(),
      version: parsed.version,
    };
  }
  const parsed = scenarioVersionDoc.parse(data);
  return {
    household: decompressHousehold(parsed.householdGz),
    savedAt: parsed.savedAt.toDate(),
    version: parsed.version,
  };
}

async function readCloseStartsHead(
  db: Database,
  scenario: string,
): Promise<null | {
  readonly closeStarts: Readonly<Record<string, number>>;
  readonly targetDb: FirestoreDb;
  readonly versionsCol: FirestoreCollection;
}> {
  if (scenario === "") {
    const versionsCol = db.household.collection(collections.householdVersions);
    const snap = await queried(
      "household.readCloses.head",
      versionsCol.orderBy("version", "desc").limit(1).get(),
    );
    const [doc] = snap.docs;
    if (doc === undefined) {
      return null;
    }
    return {
      closeStarts: householdVersionDoc.parse(doc.data()).closeStarts,
      targetDb: db.household,
      versionsCol,
    };
  }
  const branchSnap = await queried(
    "household.readCloses.branch",
    db.scenarios.collection(collections.branches).doc(branchId(scenario)).get(),
  );
  if (!branchSnap.isPresent) {
    return null;
  }
  const branch = scenarioBranchDoc.parse(branchSnap.data());
  return {
    closeStarts: branch.closeStarts,
    targetDb: db.scenarios,
    versionsCol: scenarioVersions(db.scenarios, branch.streamId),
  };
}

async function readEnd(
  db: Database,
  scenario: string,
  direction: "asc" | "desc",
): Promise<null | Version> {
  if (scenario === "") {
    const snap = await queried(
      "household.readEnd",
      db.household
        .collection(collections.householdVersions)
        .orderBy("version", direction)
        .limit(1)
        .get(),
    );
    const [doc] = snap.docs;
    if (doc === undefined) {
      return null;
    }
    const parsed = householdVersionDoc.parse(doc.data());
    return {
      household: decompressHousehold(parsed.householdGz),
      version: parsed.version,
    };
  }
  const branchSnap = await queried(
    "household.readEnd.branch",
    db.scenarios.collection(collections.branches).doc(branchId(scenario)).get(),
  );
  if (!branchSnap.isPresent) {
    return null;
  }
  const branch = scenarioBranchDoc.parse(branchSnap.data());
  const snap = await queried(
    "household.readEnd",
    scenarioVersions(db.scenarios, branch.streamId)
      .orderBy("version", direction)
      .limit(1)
      .get(),
  );
  const [doc] = snap.docs;
  if (doc === undefined) {
    return null;
  }
  const parsed = scenarioVersionDoc.parse(doc.data());
  const { decision, householdGz, reason, savedAt, version } = parsed;
  return {
    household: decompressHousehold(householdGz),
    version,
    ...(decision !== null && {
      decided: { decision, reason, savedAt: savedAt.toDate() },
    }),
  };
}

function scenarioVersions(
  scenarios: FirestoreDb,
  streamId: string,
): FirestoreCollection {
  return scenarios
    .collection(collections.streams)
    .doc(streamId)
    .collection(collections.versions);
}

async function versionCollectionOf(
  db: Database,
  scenario: string,
): Promise<FirestoreCollection | null> {
  if (scenario === "") {
    return db.household.collection(collections.householdVersions);
  }
  const branchSnap = await queried(
    "household.readAsOf.branch",
    db.scenarios.collection(collections.branches).doc(branchId(scenario)).get(),
  );
  if (!branchSnap.isPresent) {
    return null;
  }
  const branch = scenarioBranchDoc.parse(branchSnap.data());
  return scenarioVersions(db.scenarios, branch.streamId);
}

async function writeHouseholdAfter(
  householdDb: FirestoreDb,
  {
    portfolioVersion,
    version,
  }: { readonly portfolioVersion?: number; readonly version: number },
  payload: PreparedPayload,
): Promise<boolean> {
  return queried(
    "household.keepAfter",
    householdDb.runTransaction(async (tx) => {
      const versionsCol = householdDb.collection(collections.householdVersions);
      const nextVersion = version + 1;
      const nextRef = versionsCol.doc(pad10(nextVersion));
      const latestSnap = await tx.getQuery(
        versionsCol.orderBy("version", "desc").limit(1),
      );
      const nextSnap = await tx.getDoc(nextRef);
      if (portfolioVersion !== undefined) {
        const portfolioCol = householdDb.collection(
          collections.portfolioVersions,
        );
        const latestPortfolioSnap = await tx.getQuery(
          portfolioCol.orderBy("version", "desc").limit(1),
        );
        const nextPortfolioSnap = await tx.getDoc(
          portfolioCol.doc(pad10(portfolioVersion + 1)),
        );
        const [latestPortfolioDoc] = latestPortfolioSnap.docs;
        const currentPortfolioVersion =
          latestPortfolioDoc === undefined
            ? 0
            : portfolioVersionDoc.parse(latestPortfolioDoc.data()).version;
        if (
          nextPortfolioSnap.isPresent ||
          currentPortfolioVersion !== portfolioVersion
        ) {
          return false;
        }
      }
      const [latestDoc] = latestSnap.docs;
      const prev =
        latestDoc === undefined
          ? null
          : householdVersionDoc.parse(latestDoc.data());
      if (nextSnap.isPresent || (prev?.version ?? 0) !== version) {
        return false;
      }
      const savedAt = monotonicTimestamp(new Date(), prev?.savedAt);
      const closeStarts = nextCloseStarts(prev?.closeStarts ?? {}, {
        closedMonth: payload.closedMonth,
        previousClosed: prev?.closedMonth ?? null,
        version: nextVersion,
      });
      tx.create(nextRef, {
        closedMonth: payload.closedMonth,
        closeStarts,
        householdGz: payload.householdGz,
        nextId: payload.nextId,
        rateSet: payload.rateSet,
        savedAt,
        version: nextVersion,
      });
      return true;
    }),
  );
}

async function writeScenarioAfter(
  scenariosDb: FirestoreDb,
  { scenario, version }: Read,
  payload: PreparedPayload,
): Promise<boolean> {
  return queried(
    "household.keepAfter",
    scenariosDb.runTransaction(async (tx) => {
      const branchRef = scenariosDb
        .collection(collections.branches)
        .doc(branchId(scenario));
      const branchSnap = await tx.getDoc(branchRef);
      if (version === 0) {
        if (branchSnap.isPresent) {
          return false;
        }
        const streamId = randomUUID();
        const savedAt = Timestamp.fromDate(new Date());
        const closeStarts = nextCloseStarts(
          {},
          {
            closedMonth: payload.closedMonth,
            previousClosed: null,
            version: 1,
          },
        );
        tx.create(branchRef, {
          closeStarts,
          latestClosedMonth: payload.closedMonth,
          latestDecision: null,
          latestNext: payload.nextId,
          latestSavedAt: savedAt,
          latestVersion: 1,
          name: scenario,
          streamId,
        });
        tx.create(scenarioVersions(scenariosDb, streamId).doc(pad10(1)), {
          closedMonth: payload.closedMonth,
          decision: null,
          householdGz: payload.householdGz,
          rateSet: payload.rateSet,
          reason: null,
          savedAt,
          scenario,
          version: 1,
        });
        return true;
      }
      if (!branchSnap.isPresent) {
        return false;
      }
      const branch = scenarioBranchDoc.parse(branchSnap.data());
      if (branch.latestVersion !== version) {
        return false;
      }
      const nextVersion = version + 1;
      const savedAt = monotonicTimestamp(new Date(), branch.latestSavedAt);
      const closeStarts = nextCloseStarts(branch.closeStarts, {
        closedMonth: payload.closedMonth,
        previousClosed: branch.latestClosedMonth,
        version: nextVersion,
      });
      tx.update(branchRef, {
        closeStarts,
        latestClosedMonth: payload.closedMonth,
        latestDecision: null,
        latestNext: payload.nextId,
        latestSavedAt: savedAt,
        latestVersion: nextVersion,
      });
      tx.create(
        scenarioVersions(scenariosDb, branch.streamId).doc(pad10(nextVersion)),
        {
          closedMonth: payload.closedMonth,
          decision: null,
          householdGz: payload.householdGz,
          rateSet: payload.rateSet,
          reason: null,
          savedAt,
          scenario,
          version: nextVersion,
        },
      );
      return true;
    }),
  );
}
