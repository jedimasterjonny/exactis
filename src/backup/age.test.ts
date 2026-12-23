// @vitest-environment node
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  bech32Decode,
  bech32Encode,
  createCliAgeRunner,
  validateAgeRecipient,
} from "@/backup/age";
import {
  makeSyntheticClassicRecipient,
  makeSyntheticPqRecipient,
  readReadableToBuffer,
} from "@/backup/memory.fixture";

describe("age recipient validation and CLI subprocess runner", () => {
  let tmpDir = "";

  beforeAll(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "exactis-age-unit-"));
  });

  afterAll(async () => {
    await rm(tmpDir, { force: true, recursive: true });
  });

  it("validates classic age1... and post-quantum age1pq1... recipients and rejects private keys and invalid bech32", () => {
    const classic = makeSyntheticClassicRecipient(3);
    const pq = makeSyntheticPqRecipient(5);

    expect(validateAgeRecipient(`  ${classic}\n`)).toBe(classic);
    expect(validateAgeRecipient(pq)).toBe(pq);

    const classicDecoded = bech32Decode(classic);
    expect(classicDecoded.hrp).toBe("age");
    expect(classicDecoded.bytes.byteLength).toBe(32);

    const pqDecoded = bech32Decode(pq);
    expect(pqDecoded.hrp).toBe("age1pq");
    expect(pqDecoded.bytes.byteLength).toBe(1216);

    const uppercaseEncoded = bech32Encode(
      "AGE-SECRET-KEY-",
      new Uint8Array(32).fill(9),
    );
    expect(uppercaseEncoded.startsWith("AGE-SECRET-KEY-1")).toBe(true);
    expect(bech32Decode(uppercaseEncoded).hrp).toBe("age-secret-key-");
    expect(() => validateAgeRecipient(uppercaseEncoded)).toThrow(
      /Refusing private key/u,
    );
    expect(() => validateAgeRecipient("AGE-SECRET-KEY-PQ-1AAAA")).toThrow(
      /Refusing private key/u,
    );
    expect(() => validateAgeRecipient("not-a-recipient")).toThrow(
      /Invalid AGE_RECIPIENT/u,
    );

    const corruptedClassic = `${classic.slice(0, -1)}${classic.at(-1) === "q" ? "p" : "q"}`;
    expect(() => validateAgeRecipient(corruptedClassic)).toThrow(/checksum/u);

    const corruptedPq = `${pq.slice(0, -1)}${pq.at(-1) === "q" ? "p" : "q"}`;
    expect(() => validateAgeRecipient(corruptedPq)).toThrow(/checksum/u);

    expect(() => bech32Decode("Age1qpzry9x8")).toThrow(/Mixed case/u);
    expect(() => bech32Decode("1abcdef")).toThrow(/separator position/u);
    expect(() => bech32Decode("age1abc")).toThrow(/separator position/u);
    expect(() => bech32Decode("age1bbbbbb!")).toThrow(
      /Invalid bech32 character/u,
    );
    const singleByte = bech32Encode("age", new Uint8Array([0xff]));
    expect(bech32Decode(singleByte).bytes).toStrictEqual(
      new Uint8Array([0xff]),
    );
    const exactFiveBytes = bech32Encode("t", new Uint8Array([0, 0, 0, 0, 0]));
    expect(bech32Decode(exactFiveBytes).bytes.byteLength).toBe(5);
  });

  it("rejects non-zero trailing bech32 padding bits", () => {
    const charset = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
    const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
    const hrp = "t";
    const hrpExp = [hrp.charCodeAt(0) >>> 5, 0, hrp.charCodeAt(0) & 31];
    const values = [...hrpExp, 1, 0, 0, 0, 0, 0, 0];
    let chk = 1;
    for (const v of values) {
      const b = chk >>> 25;
      chk = ((chk & 0x1ffffff) << 5) ^ v;
      for (const [idx, g] of gen.entries()) {
        const bit = (b >>> idx) & 1;
        chk ^= bit === 1 ? g : 0;
      }
    }
    const polymod = chk ^ 1;
    let suffix = charset.charAt(1);
    for (let i = 0; i < 6; i += 1) {
      suffix += charset.charAt((polymod >>> (5 * (5 - i))) & 31);
    }
    expect(() => bech32Decode(`t1${suffix}`)).toThrow(/bit padding/u);
  });

  it("pipes stdin/stdout safely through the CLI subprocess and handles failures cleanly", async () => {
    const recipient = makeSyntheticClassicRecipient(2);
    const dummyKeyPath = path.join(tmpDir, "key.txt");

    const catScript = path.join(tmpDir, "cat.sh");
    await writeFile(catScript, "#!/bin/sh\ncat\n");
    await chmod(catScript, 0o755);

    const runner = createCliAgeRunner(catScript);
    const enc = runner.encryptStream(
      Readable.from([Buffer.from("hello-age")]),
      recipient,
    );
    expect(await readReadableToBuffer(enc.output)).toStrictEqual(
      Buffer.from("hello-age"),
    );
    await enc.done;

    const dec = runner.decryptStream(
      Readable.from([Buffer.from("hello-dec")]),
      dummyKeyPath,
    );
    expect(await readReadableToBuffer(dec.output)).toStrictEqual(
      Buffer.from("hello-dec"),
    );
    await dec.done;

    expect(() =>
      runner.decryptStream(Readable.from([Buffer.from("x")]), "   "),
    ).toThrow(/valid file path/u);
    expect(() =>
      runner.decryptStream(Readable.from([Buffer.from("x")]), "-"),
    ).toThrow(/valid file path/u);
    expect(() =>
      runner.decryptStream(
        Readable.from([Buffer.from("x")]),
        path.join(tmpDir, "a\0b"),
      ),
    ).toThrow(/valid file path/u);

    // Non-zero exit with stderr detail
    const failWithStderr = path.join(tmpDir, "fail-stderr.sh");
    await writeFile(
      failWithStderr,
      "#!/bin/sh\nprintf 'partial'\nprintf 'bad key\\n' >&2\nexit 2\n",
    );
    await chmod(failWithStderr, 0o755);
    const failRunner = createCliAgeRunner(failWithStderr);
    const badEnc = failRunner.encryptStream(
      Readable.from([Buffer.from("data")]),
      recipient,
    );
    await expect(readReadableToBuffer(badEnc.output)).rejects.toThrow(
      /age encrypt exited with code 2: bad key/u,
    );
    await expect(badEnc.done).rejects.toThrow(
      /age encrypt exited with code 2/u,
    );

    // Non-zero exit without stderr detail
    const failQuiet = path.join(tmpDir, "fail-quiet.sh");
    await writeFile(failQuiet, "#!/bin/sh\nexit 3\n");
    await chmod(failQuiet, 0o755);
    const quietEnc = createCliAgeRunner(failQuiet).encryptStream(
      Readable.from([Buffer.from("data")]),
      recipient,
    );
    await expect(readReadableToBuffer(quietEnc.output)).rejects.toThrow(
      /age encrypt exited with code 3$/u,
    );

    // Signal termination
    const signalScript = path.join(tmpDir, "signal.sh");
    await writeFile(signalScript, "#!/bin/sh\nkill -TERM $$\n");
    await chmod(signalScript, 0o755);
    const sigDec = createCliAgeRunner(signalScript).decryptStream(
      Readable.from([Buffer.from("data")]),
      dummyKeyPath,
    );
    await expect(readReadableToBuffer(sigDec.output)).rejects.toThrow(
      /signal SIGTERM/u,
    );

    // Missing binary -> spawn error
    const missingEnc = createCliAgeRunner(
      path.join(tmpDir, "does-not-exist"),
    ).encryptStream(Readable.from([Buffer.from("data")]), recipient);
    await expect(readReadableToBuffer(missingEnc.output)).rejects.toThrow(
      /Failed to execute age binary/u,
    );

    // Upstream stream error -> kills child and rejects
    const slowScript = path.join(tmpDir, "slow.sh");
    await writeFile(slowScript, "#!/bin/sh\ncat\nsleep 5\n");
    await chmod(slowScript, 0o755);
    const failingInput = new Readable({
      read(): void {
        this.destroy(new Error("upstream failure"));
      },
    });
    const upEnc = createCliAgeRunner(slowScript).encryptStream(
      failingInput,
      recipient,
    );
    await expect(readReadableToBuffer(upEnc.output)).rejects.toThrow(
      /upstream failure/u,
    );

    // Downstream destroys output early -> terminates child and settles `done` cleanly
    const hangingInput = new Readable({
      read(): void {
        // intentionally stays open until destroyed
      },
    });
    const earlyEnc = createCliAgeRunner(slowScript).encryptStream(
      hangingInput,
      recipient,
    );
    earlyEnc.output.destroy();
    await expect(earlyEnc.done).rejects.toThrow(
      /output stream closed before completion/u,
    );

    // Child emits >64 KiB and exits 0 while downstream destroys output early -> `done` still settles
    const burstScript = path.join(tmpDir, "burst.sh");
    await writeFile(
      burstScript,
      "#!/bin/sh\ndd if=/dev/zero bs=1024 count=128 2>/dev/null\n",
    );
    await chmod(burstScript, 0o755);
    const burstEnc = createCliAgeRunner(burstScript).encryptStream(
      Readable.from([Buffer.from("x")]),
      recipient,
    );
    await new Promise<void>((resolve) => {
      burstEnc.output.once("readable", resolve);
    });
    burstEnc.output.destroy();
    await expect(burstEnc.done).rejects.toThrow(
      /output stream closed before completion/u,
    );
  });

  it("ignores stdin EPIPE when the subprocess closes stdin before exiting", async () => {
    const recipient = makeSyntheticClassicRecipient(4);
    const closeStdinScript = path.join(tmpDir, "close-stdin.sh");
    await writeFile(
      closeStdinScript,
      "#!/bin/sh\nexec <&-\nprintf 'r'\nsleep 0.2\nexit 4\n",
    );
    await chmod(closeStdinScript, 0o755);

    const epipeInput = new Readable({
      read(): void {
        // Pushed once the child signals that fd 0 is closed.
      },
    });
    const epipeEnc = createCliAgeRunner(closeStdinScript).encryptStream(
      epipeInput,
      recipient,
    );
    await new Promise<void>((resolve) => {
      epipeEnc.output.once("readable", resolve);
    });
    epipeInput.push(Buffer.alloc(1024, 0x41));
    epipeInput.push(null);
    await expect(readReadableToBuffer(epipeEnc.output)).rejects.toThrow(
      /age encrypt exited with code 4$/u,
    );
    await expect(epipeEnc.done).rejects.toThrow(
      /age encrypt exited with code 4$/u,
    );
  });
});
