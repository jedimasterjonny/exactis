import { Timestamp } from "@google-cloud/firestore";
import { gunzipSync, gzipSync, strFromU8, strToU8 } from "fflate";
import { createHash } from "node:crypto";
import * as z from "zod";

import type { Month } from "@/data/schedule";

// Firestore collection and subcollection names across both databases:
// `(default)` holds append-only `household_versions` and `portfolio_versions`;
// `scenarios` holds mutable `branches`, `streams/{streamId}/versions`, and
// `tombstones`.
export const collections = {
  branches: "branches",
  householdVersions: "household_versions",
  portfolioVersions: "portfolio_versions",
  streams: "streams",
  tombstones: "tombstones",
  versions: "versions",
} as const;

export type DecisionKind = "adopted" | "rejected";

const decisionSchema = z.enum(["adopted", "rejected"]);

const positiveVersion = z.number().int().positive();

const maxPad10Version = 9_999_999_999;

const strictMonth = z.strictObject({
  month: z.number().int().min(0).max(11),
  year: z.number().int(),
});

const closeProbe = z.looseObject({
  asOf: strictMonth,
  points: z.array(z.unknown()),
});

const pointMonth = z.looseObject({ month: strictMonth });

const metadataProbe = z.looseObject({
  next: z.number().int().nonnegative().optional(),
  rateSet: z.string().optional(),
});

// Stored document shape in `(default)` -> `household_versions/{pad10(version)}`.
// `householdGz` and `closeStarts` carry single-field index exemptions so
// large payloads and month maps never inflate Firestore's index entry count.
export const householdVersionDoc = z.object({
  closedMonth: z.number().int().nullable(),
  closeStarts: z.record(z.string(), positiveVersion),
  householdGz: z.instanceof(Uint8Array),
  nextId: z.number().int().nonnegative(),
  rateSet: z.string().nullable(),
  savedAt: z.instanceof(Timestamp),
  version: positiveVersion,
});

// Stored document shape in `(default)` -> `portfolio_versions/{pad10(version)}`.
// Binary bytes live in GCS at `objectPath`, pinned by `generation` and `sha256`.
export const portfolioVersionDoc = z.object({
  byteLength: z.number().int().nonnegative(),
  fileName: z.string().min(1),
  generation: z.string().min(1),
  objectPath: z.string().min(1),
  savedAt: z.instanceof(Timestamp),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  version: positiveVersion,
});

// Stored summary document in `scenarios` -> `branches/{branchId(name)}`.
export const scenarioBranchDoc = z.object({
  closeStarts: z.record(z.string(), positiveVersion),
  latestClosedMonth: z.number().int().nullable(),
  latestDecision: decisionSchema.nullable(),
  latestNext: z.number().int().nonnegative(),
  latestSavedAt: z.instanceof(Timestamp),
  latestVersion: positiveVersion,
  name: z.string().min(1),
  streamId: z.string().min(1),
});

// Stored version document in `scenarios` -> `streams/{streamId}/versions/{pad10(version)}`.
export const scenarioVersionDoc = z.object({
  closedMonth: z.number().int().nullable(),
  decision: decisionSchema.nullable(),
  householdGz: z.instanceof(Uint8Array),
  rateSet: z.string().nullable(),
  reason: z.string().nullable(),
  savedAt: z.instanceof(Timestamp),
  scenario: z.string().min(1),
  version: positiveVersion,
});

// Deterministic, Firestore-safe document id for a branch: `"household"` for
// the household itself and `"s_" + sha256Hex(name)` for any named scenario,
// so names containing `/`, `.`, `..`, `__...__`, or personal text never
// enter Firestore document paths or gRPC error strings.
export function branchId(scenario: string): string {
  return scenario === ""
    ? "household"
    : `s_${createHash("sha256").update(scenario, "utf8").digest("hex")}`;
}

// Encoded month (`year * 12 + month`) iff `asOf` and `points.at(-1).month`
// are both exact two-key `{ month, year }` objects with equal integer values;
// null otherwise, matching Postgres jsonb equality so any extra key or
// mismatched point breaks a month's close run.
export function closedMonthOf(household: unknown): null | number {
  const probed = closeProbe.safeParse(household);
  if (!probed.success) {
    return null;
  }
  const lastPoint = pointMonth.safeParse(probed.data.points.at(-1));
  if (!lastPoint.success) {
    return null;
  }
  const { asOf } = probed.data;
  const last = lastPoint.data.month;
  return asOf.year === last.year && asOf.month === last.month
    ? monthCode(asOf)
    : null;
}

// Gzips a household document as UTF-8 JSON with a zero mtime header so
// nested arrays (such as BNY correlation matrices) bypass Firestore's
// nested-array prohibition and stay well under the 1 MiB document ceiling.
export function compressHousehold(household: unknown): Uint8Array<ArrayBuffer> {
  return new Uint8Array(
    gzipSync(strToU8(JSON.stringify(household)), { mtime: 0 }),
  );
}

// Restores a gzipped UTF-8 JSON household document stored in `householdGz`.
export function decompressHousehold(bytes: Uint8Array): unknown {
  return JSON.parse(strFromU8(gunzipSync(bytes)));
}

// Extracts the scalar query fields stored alongside `householdGz`.
export function householdMetadata(household: unknown): {
  readonly closedMonth: null | number;
  readonly nextId: number;
  readonly rateSet: null | string;
} {
  const probed = metadataProbe.safeParse(household);
  return {
    closedMonth: closedMonthOf(household),
    nextId: probed.success ? (probed.data.next ?? 0) : 0,
    rateSet: probed.success ? (probed.data.rateSet ?? null) : null,
  };
}

// Clamps a new save timestamp so `savedAt` is monotonically non-decreasing
// along a branch, keeping Firestore `(savedAt DESC, version DESC)` ordering
// equivalent to Postgres `ORDER BY version DESC` even across clock skew or
// sub-millisecond migrated timestamps.
export function monotonicTimestamp(now: Date, previous?: Timestamp): Timestamp {
  const candidate = Timestamp.fromDate(now);
  if (previous === undefined) {
    return candidate;
  }
  if (
    candidate.seconds < previous.seconds ||
    (candidate.seconds === previous.seconds &&
      candidate.nanoseconds < previous.nanoseconds)
  ) {
    return previous;
  }
  return candidate;
}

// Encodes a calendar month as a reversible integer key for `closedMonth`
// and `closeStarts`.
export function monthCode({ month, year }: Month): number {
  return year * 12 + month;
}

// Advances the immutable `closeStarts` map for the next version on a branch,
// recording `version` as the start of `closedMonth`'s latest unbroken run
// whenever a new run begins.
export function nextCloseStarts(
  previous: Readonly<Record<string, number>>,
  step: {
    readonly closedMonth: null | number;
    readonly previousClosed: null | number;
    readonly version: number;
  },
): Record<string, number> {
  if (step.closedMonth === null || step.closedMonth === step.previousClosed) {
    return { ...previous };
  }
  return { ...previous, [String(step.closedMonth)]: step.version };
}

// Zero-padded 10-digit Firestore document id for a positive version number.
export function pad10(version: number): string {
  if (!Number.isInteger(version) || version < 1 || version > maxPad10Version) {
    throw new RangeError(`Invalid version number: ${String(version)}`);
  }
  return String(version).padStart(10, "0");
}

// Crash-safe unique GCS object path for a `.portfolio` version upload.
export function portfolioObjectPath(version: number, uuid: string): string {
  return `portfolio/${pad10(version)}-${uuid}.portfolio`;
}

// Lowercase hex SHA-256 digest of raw bytes.
export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
