// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  bytesEqual,
  canonicalJson,
  compareUtf8Bytes,
  isRecord,
  sha256Hex,
  toBuffer,
  toIsolatedUint8Array,
} from "@/backup/codec";

describe("backup codec helpers", () => {
  it("compares byte arrays accurately", () => {
    expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(
      true,
    );
    expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(
      false,
    );
    expect(bytesEqual(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
  });

  it("isolates Uint8Array views onto their own ArrayBuffer", () => {
    const backing = new Uint8Array([10, 20, 30, 40]);
    const slice = backing.subarray(1, 3);
    const isolated = toIsolatedUint8Array(slice);
    expect(isolated.byteOffset).toBe(0);
    expect(isolated.byteLength).toBe(2);
    expect(toBuffer(isolated)).toStrictEqual(Buffer.from([20, 30]));
    backing[1] = 99;
    expect(isolated[0]).toBe(20);
  });

  it("produces canonical JSON with sorted keys and standard edge cases", () => {
    expect(canonicalJson(null)).toBe("null");
    expect(canonicalJson(true)).toBe("true");
    expect(canonicalJson(false)).toBe("false");
    expect(canonicalJson(42)).toBe("42");
    expect(canonicalJson(Number.NaN)).toBe("null");
    expect(canonicalJson(Number.POSITIVE_INFINITY)).toBe("null");
    expect(canonicalJson("hello")).toBe('"hello"');
    expect(canonicalJson([1, undefined, "a"])).toBe('[1,null,"a"]');
    expect(canonicalJson({ a: 1, aa: 0, b: 2, c: undefined })).toBe(
      '{"a":1,"aa":0,"b":2}',
    );
    expect(
      canonicalJson(
        Object.fromEntries([
          ["z", 1],
          ["a", 2],
        ]),
      ),
    ).toBe('{"a":2,"z":1}');
    expect(() => canonicalJson(Symbol("x"))).toThrow(/Unsupported value type/u);
  });

  it("computes SHA-256 hex digests, UTF-8 ordering, and record guards", () => {
    expect(sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(compareUtf8Bytes("a", "b")).toBeLessThan(0);
    expect(compareUtf8Bytes("b", "a")).toBeGreaterThan(0);
    expect(compareUtf8Bytes("a", "a")).toBe(0);
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord("text")).toBe(false);
  });
});
