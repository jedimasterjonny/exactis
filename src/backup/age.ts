import type { Readable } from "node:stream";

import { spawn } from "node:child_process";
import { PassThrough } from "node:stream";

import { toIsolatedUint8Array } from "@/backup/codec";

// `age` encryption/decryption wrapper implementing BIP-0173 bech32 recipient
// validation (both classic X25519 `age1...` and post-quantum ML-KEM-768+X25519
// `age1pq1...`) and safe `PassThrough` CLI piping (`age -r` / `age -d -i`)
// with `shell: false` so non-zero `age` exits never commit truncated objects.

const bech32Charset = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const ageClassicRecipientRe = /^age1[02-9ac-hj-np-z]{58}$/u;
const agePqRecipientRe = /^age1pq1[02-9ac-hj-np-z]{1952}$/u;
const bech32Generators = [
  0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3,
] as const;

export interface AgeRunner {
  readonly decryptStream: (
    input: Readable,
    identityFilePath: string,
  ) => AgeStreamHandle;
  readonly encryptStream: (
    input: Readable,
    recipient: string,
  ) => AgeStreamHandle;
}

export interface AgeStreamHandle {
  readonly done: Promise<void>;
  readonly output: Readable;
}

export function bech32Decode(str: string): {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly hrp: string;
} {
  const isLower = str === str.toLowerCase();
  const isUpper = str === str.toUpperCase();
  if (!isLower && !isUpper) {
    throw new Error("Mixed case in bech32 string");
  }
  const lowered = str.toLowerCase();
  const sepIndex = lowered.lastIndexOf("1");
  if (sepIndex < 1 || sepIndex + 7 > lowered.length) {
    throw new Error("Invalid bech32 separator position");
  }
  const hrp = lowered.slice(0, sepIndex);
  const values: number[] = [];
  for (const ch of lowered.slice(sepIndex + 1)) {
    const idx = bech32Charset.indexOf(ch);
    if (idx === -1) {
      throw new Error("Invalid bech32 character");
    }
    values.push(idx);
  }
  if (bech32Polymod([...bech32HrpExpand(hrp), ...values]) !== 1) {
    throw new Error("Invalid bech32 checksum");
  }
  const data = values.slice(0, -6);
  const rawBytes = convertBits({
    data,
    fromBits: 5,
    shouldPad: false,
    toBits: 8,
  });
  return { bytes: toIsolatedUint8Array(Uint8Array.from(rawBytes)), hrp };
}

export function bech32Encode(hrp: string, bytes: Uint8Array): string {
  const lowerHrp = hrp.toLowerCase();
  const data = convertBits({
    data: bytes,
    fromBits: 8,
    shouldPad: true,
    toBits: 5,
  });
  const polymod =
    bech32Polymod([...bech32HrpExpand(lowerHrp), ...data, 0, 0, 0, 0, 0, 0]) ^
    1;
  const checksum: number[] = [];
  for (let i = 0; i < 6; i += 1) {
    checksum.push((polymod >>> (5 * (5 - i))) & 31);
  }
  const chars = [...data, ...checksum]
    .map((digit) => bech32Charset.charAt(digit))
    .join("");
  const encoded = `${lowerHrp}1${chars}`;
  return hrp === hrp.toUpperCase() ? encoded.toUpperCase() : encoded;
}

export function createCliAgeRunner(ageBinary = "age"): AgeRunner {
  return {
    decryptStream(input: Readable, identityFilePath: string): AgeStreamHandle {
      const trimmedPath = identityFilePath.trim();
      if (
        trimmedPath === "" ||
        trimmedPath === "-" ||
        trimmedPath.includes("\0")
      ) {
        throw new Error("Identity key file path must be a valid file path");
      }
      return runAgeCliSubprocess({
        ageBinary,
        args: ["-d", "-i", trimmedPath],
        input,
        opLabel: "decrypt",
      });
    },

    encryptStream(input: Readable, rawRecipient: string): AgeStreamHandle {
      const recipient = validateAgeRecipient(rawRecipient);
      return runAgeCliSubprocess({
        ageBinary,
        args: ["-r", recipient],
        input,
        opLabel: "encrypt",
      });
    },
  };
}

export function validateAgeRecipient(rawRecipient: string): string {
  const recipient = rawRecipient.trim();
  if (recipient.startsWith("AGE-SECRET-KEY-")) {
    throw new Error(
      "Refusing private key in AGE_RECIPIENT: pass public age1... or age1pq1... recipient only",
    );
  }
  const isClassic = ageClassicRecipientRe.test(recipient);
  const isPostQuantum = agePqRecipientRe.test(recipient);
  if (!isClassic && !isPostQuantum) {
    throw new Error(
      "Invalid AGE_RECIPIENT: must be a valid age1... (X25519) or age1pq1... (ML-KEM-768+X25519) public key",
    );
  }
  // Verify BIP-0173 bech32 checksum; regex already fixes HRP and payload size:
  // classic X25519 = hrp "age", 32 bytes; post-quantum = hrp "age1pq", 1216 bytes.
  bech32Decode(recipient);
  return recipient;
}

function bech32HrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < hrp.length; i += 1) {
    out.push(hrp.charCodeAt(i) >>> 5);
  }
  out.push(0);
  for (let i = 0; i < hrp.length; i += 1) {
    out.push(hrp.charCodeAt(i) & 31);
  }
  return out;
}

function bech32Polymod(values: readonly number[]): number {
  let chk = 1;
  for (const value of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ value;
    for (const [bit, generator] of bech32Generators.entries()) {
      if (((top >>> bit) & 1) !== 0) {
        chk ^= generator;
      }
    }
  }
  return chk;
}

function convertBits(params: {
  readonly data: readonly number[] | Uint8Array;
  readonly fromBits: number;
  readonly shouldPad: boolean;
  readonly toBits: number;
}): number[] {
  let acc = 0;
  let bits = 0;
  const maxv = (1 << params.toBits) - 1;
  const result: number[] = [];
  for (const value of params.data) {
    acc = (acc << params.fromBits) | value;
    bits += params.fromBits;
    while (bits >= params.toBits) {
      bits -= params.toBits;
      result.push((acc >>> bits) & maxv);
    }
  }
  if (params.shouldPad) {
    if (bits > 0) {
      result.push((acc << (params.toBits - bits)) & maxv);
    }
  } else if (
    bits >= params.fromBits ||
    ((acc << (params.toBits - bits)) & maxv) !== 0
  ) {
    throw new Error("Invalid bech32 bit padding");
  }
  return result;
}

function runAgeCliSubprocess(params: {
  readonly ageBinary: string;
  readonly args: readonly string[];
  readonly input: Readable;
  readonly opLabel: "decrypt" | "encrypt";
}): AgeStreamHandle {
  const { ageBinary, args, input, opLabel } = params;
  const out = new PassThrough();
  const child = spawn(ageBinary, [...args], {
    shell: false,
    stdio: ["pipe", "pipe", "pipe"],
  });

  const stderrChunks: Buffer[] = [];
  child.stderr.on("data", (chunk: Buffer) => {
    stderrChunks.push(chunk);
  });

  // Prevent unhandled EPIPE if `age` exits early while upstream is still writing.
  child.stdin.on("error", () => undefined);

  // Pipe child.stdout with `{ end: false }` so downstream NEVER sees EOF until
  // `child` has exited with code === 0 and signal === null.
  child.stdout.pipe(out, { end: false });

  let isSettled = false;
  let hasStdoutEnded = false;
  let isCloseOk = false;

  const stopSubprocess = (err?: Error): void => {
    input.unpipe(child.stdin);
    child.stdout.unpipe(out);
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    if (!input.destroyed) {
      input.destroy(err);
    }
    if (!child.killed && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
    }
  };

  const done = new Promise<void>((resolve, reject) => {
    const maybeFinish = (): void => {
      if (!isSettled && hasStdoutEnded && isCloseOk) {
        isSettled = true;
        out.end();
        resolve();
      }
    };

    const fail = (err: Error): void => {
      if (isSettled) {
        return;
      }
      isSettled = true;
      stopSubprocess(err);
      if (!out.destroyed) {
        out.destroy(err);
      }
      reject(err);
    };

    input.on("error", (err: Error) => {
      fail(err);
    });
    child.stdout.once("end", () => {
      hasStdoutEnded = true;
      maybeFinish();
    });
    child.once("error", (err) => {
      fail(new Error(`Failed to execute age binary: ${err.message}`));
    });
    child.once("close", (code, signal) => {
      if (code === 0 && signal === null) {
        isCloseOk = true;
        maybeFinish();
      } else {
        const detail = Buffer.concat(stderrChunks).toString("utf8").trim();
        const exitDesc =
          signal === null ? `code ${String(code)}` : `signal ${signal}`;
        const suffix = detail === "" ? "" : `: ${detail}`;
        fail(new Error(`age ${opLabel} exited with ${exitDesc}${suffix}`));
      }
    });

    // Terminate the subprocess and settle `done` if downstream aborts early.
    out.once("close", () => {
      if (!isSettled) {
        fail(
          new Error(`age ${opLabel} output stream closed before completion`),
        );
      }
    });
  });
  done.catch(() => undefined);

  input.pipe(child.stdin);

  return { done, output: out };
}
