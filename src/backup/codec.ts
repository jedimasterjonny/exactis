import { createHash } from "node:crypto";

// Pure byte, digest, and canonical JSON helpers shared across the backup job
// and disaster-recovery restore CLI.

export function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) {
    return false;
  }
  return Buffer.compare(toBuffer(left), toBuffer(right)) === 0;
}

// Locale-independent canonical JSON: sorts all object keys by UTF-16 code
// unit, preserves array ordering and JSON primitive encoding, and omits
// undefined object properties (matching JSON.stringify).
export function canonicalJson(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) : "null";
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "object") {
    return canonicalJsonObject(value);
  }
  throw new Error(`Unsupported value type in canonicalJson: ${typeof value}`);
}

// UTF-8 byte order comparator for deterministic archive ordering.
export function compareUtf8Bytes(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function toBuffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function toIsolatedUint8Array(
  bytes: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  out.set(bytes);
  return out;
}

function canonicalJsonObject(value: object): string {
  if (Array.isArray(value)) {
    const items = value.map((item) =>
      item === undefined ? "null" : canonicalJson(item),
    );
    return `[${items.join(",")}]`;
  }
  const entries = Object.entries(value).sort(([left], [right]) =>
    left < right ? -1 : 1,
  );
  const parts: string[] = [];
  for (const [key, entry] of entries) {
    if (entry !== undefined) {
      parts.push(`${JSON.stringify(key)}:${canonicalJson(entry)}`);
    }
  }
  return `{${parts.join(",")}}`;
}
