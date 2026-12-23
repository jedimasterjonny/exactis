// @vitest-environment node
import { createHash } from "node:crypto";
import http from "node:http";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { HttpMethod } from "@/backup/sigv4";

import { readReadableToBuffer } from "@/backup/memory.fixture";
import {
  buildCanonicalQueryString,
  encodeRfc3986,
  encodeS3Path,
  R2Client,
  signAwsV4Request,
} from "@/backup/sigv4";

interface LocalR2Stub {
  readonly abortedUploadIds: string[];
  readonly activeMultiparts: Map<
    string,
    { readonly key: string; readonly parts: Map<number, Buffer> }
  >;
  readonly close: () => Promise<void>;
  readonly endpoint: string;
  readonly objects: Map<string, Buffer>;
  readonly setFailUploadPart: (partNumber: null | number) => void;
}

interface StubContext {
  readonly abortedUploadIds: string[];
  readonly activeMultiparts: Map<
    string,
    { readonly key: string; readonly parts: Map<number, Buffer> }
  >;
  readonly expectedAccessKey: string;
  readonly expectedSecretKey: string;
  readonly getFailUploadPart: () => null | number;
  readonly nextUploadId: () => string;
  readonly objects: Map<string, Buffer>;
  readonly resetFailUploadPart: () => void;
}

function digestEtag(buf: Buffer): string {
  return `"${createHash("sha256").update(buf).digest("hex").slice(0, 32)}"`;
}

function handleMultipartStub(
  ctx: StubContext,
  params: {
    readonly body: Buffer;
    readonly method: HttpMethod;
    readonly objectKey: string;
    readonly reqUrl: URL;
    readonly res: http.ServerResponse;
  },
): void {
  const { body, method, objectKey, reqUrl, res } = params;
  if (method === "POST" && reqUrl.searchParams.has("uploads")) {
    const uploadId = ctx.nextUploadId();
    ctx.activeMultiparts.set(uploadId, { key: objectKey, parts: new Map() });
    res.statusCode = 200;
    res.setHeader("content-type", "application/xml");
    res.end(
      `<InitiateMultipartUploadResult><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`,
    );
    return;
  }

  const uploadId = reqUrl.searchParams.get("uploadId") ?? "";
  if (method === "DELETE") {
    ctx.activeMultiparts.delete(uploadId);
    ctx.abortedUploadIds.push(uploadId);
    res.statusCode = 204;
    res.end();
    return;
  }

  const mp = ctx.activeMultiparts.get(uploadId);
  if (mp === undefined) {
    res.statusCode = 404;
    res.end();
    return;
  }

  if (method === "PUT") {
    const partNumber = Number(reqUrl.searchParams.get("partNumber") ?? "0");
    if (ctx.getFailUploadPart() === partNumber) {
      ctx.resetFailUploadPart();
      res.statusCode = 500;
      res.end();
      return;
    }
    mp.parts.set(partNumber, body);
    res.statusCode = 200;
    res.setHeader("etag", digestEtag(body));
    res.end();
    return;
  }

  const ordered = [...mp.parts.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, buf]) => buf);
  const full = Buffer.concat(ordered);
  ctx.objects.set(mp.key, full);
  ctx.activeMultiparts.delete(uploadId);
  const etag = digestEtag(full);
  res.statusCode = 200;
  res.setHeader("content-type", "application/xml");
  res.setHeader("etag", etag);
  res.end(
    `<CompleteMultipartUploadResult><ETag>${etag}</ETag></CompleteMultipartUploadResult>`,
  );
}

async function handleStubRequest(
  ctx: StubContext,
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  const reqUrl = new URL(
    req.url ?? "/",
    `http://${req.headers.host ?? "127.0.0.1"}`,
  );
  const body = await readReadableToBuffer(req);
  const method = toHttpMethod(req.method ?? "GET");

  const authStatus = verifySigV4Header(ctx, { body, method, req, reqUrl });
  if (authStatus !== 200) {
    res.statusCode = authStatus;
    res.end();
    return;
  }

  const slashIdx = reqUrl.pathname.indexOf("/", 1);
  const objectKey =
    slashIdx === -1
      ? ""
      : decodeURIComponent(reqUrl.pathname.slice(slashIdx + 1));

  if (
    reqUrl.searchParams.has("uploads") ||
    reqUrl.searchParams.has("uploadId")
  ) {
    handleMultipartStub(ctx, { body, method, objectKey, reqUrl, res });
    return;
  }

  if (method === "PUT") {
    ctx.objects.set(objectKey, body);
    res.statusCode = 200;
    res.setHeader("etag", digestEtag(body));
    res.end();
    return;
  }

  if (method === "GET") {
    const found = ctx.objects.get(objectKey);
    res.statusCode = found === undefined ? 404 : 200;
    res.end(found);
    return;
  }

  res.statusCode = 405;
  res.end();
}

async function startLocalR2Stub(
  expectedAccessKey: string,
  expectedSecretKey: string,
): Promise<LocalR2Stub> {
  const objects = new Map<string, Buffer>();
  const activeMultiparts = new Map<
    string,
    { readonly key: string; readonly parts: Map<number, Buffer> }
  >();
  const abortedUploadIds: string[] = [];
  let uploadCounter = 0;
  let failUploadPart: null | number = null;

  const ctx: StubContext = {
    abortedUploadIds,
    activeMultiparts,
    expectedAccessKey,
    expectedSecretKey,
    getFailUploadPart: () => failUploadPart,
    nextUploadId: () => {
      uploadCounter += 1;
      return `upload-${String(uploadCounter)}`;
    },
    objects,
    resetFailUploadPart: () => {
      failUploadPart = null;
    },
  };

  const server = http.createServer((req, res) => {
    void handleStubRequest(ctx, req, res);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address !== "object") {
    throw new Error("Expected TCP address for local R2 stub");
  }

  return {
    abortedUploadIds,
    activeMultiparts,
    close: async (): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        });
      }),
    endpoint: `http://127.0.0.1:${String(address.port)}`,
    objects,
    setFailUploadPart: (partNumber: null | number): void => {
      failUploadPart = partNumber;
    },
  };
}

function toHttpMethod(raw: string): HttpMethod {
  switch (raw) {
    case "DELETE":
    case "GET":
    case "HEAD":
    case "POST":
    case "PUT": {
      return raw;
    }
    default: {
      return "GET";
    }
  }
}

function verifySigV4Header(
  ctx: StubContext,
  params: {
    readonly body: Buffer;
    readonly method: HttpMethod;
    readonly req: http.IncomingMessage;
    readonly reqUrl: URL;
  },
): number {
  const payloadHash = String(params.req.headers["x-amz-content-sha256"] ?? "");
  const amzDate = String(params.req.headers["x-amz-date"] ?? "");
  const auth = params.req.headers.authorization ?? "";
  const expectedHash = createHash("sha256").update(params.body).digest("hex");
  const dateMatch = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/u.exec(
    amzDate,
  );
  if (payloadHash !== expectedHash || dateMatch === null) {
    return 400;
  }

  const reqNow = new Date(
    Date.UTC(
      Number(dateMatch[1]),
      Number(dateMatch[2]) - 1,
      Number(dateMatch[3]),
      Number(dateMatch[4]),
      Number(dateMatch[5]),
      Number(dateMatch[6]),
    ),
  );
  const extraHeaders: Record<string, string> = {};
  if (typeof params.req.headers["content-type"] === "string") {
    extraHeaders["content-type"] = params.req.headers["content-type"];
  }
  const expectedSig = signAwsV4Request({
    credentials: {
      accessKeyId: ctx.expectedAccessKey,
      secretAccessKey: ctx.expectedSecretKey,
    },
    headers: extraHeaders,
    method: params.method,
    now: reqNow,
    payloadHash,
    url: params.reqUrl,
  });
  return auth === expectedSig.authorization ? 200 : 403;
}

describe("AWS SigV4 signer and R2Client", () => {
  const accessKey = "TESTACCESSKEY123";
  const secretKey = "TestSecretKey4567890+/=";
  let stub: LocalR2Stub;

  beforeAll(async () => {
    stub = await startLocalR2Stub(accessKey, secretKey);
  });

  afterAll(async () => {
    await stub.close();
  });

  it("matches official AWS SigV4 S3 GetObject reference test vector and encodes RFC 3986 paths/queries", () => {
    const url = new URL("https://examplebucket.s3.amazonaws.com/test.txt");
    const signed = signAwsV4Request({
      credentials: {
        accessKeyId: "AKIAIOSFODNN7EXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      },
      headers: { range: "bytes=0-9" },
      method: "GET",
      now: new Date("2013-05-24T00:00:00Z"),
      payloadHash:
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      region: "us-east-1",
      service: "s3",
      url,
    });
    expect(signed.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );

    expect(encodeRfc3986("a!b'c(d)e*f")).toBe("a%21b%27c%28d%29e%2Af");
    expect(encodeS3Path("demo-bucket")).toBe("/demo-bucket");
    expect(encodeS3Path("demo-bucket", "a/b c")).toBe("/demo-bucket/a/b%20c");

    const params = new URLSearchParams();
    params.append("b", "2");
    params.append("a", "2");
    params.append("a", "1");
    params.append("a", "1");
    params.append("a", "3");
    expect(buildCanonicalQueryString(params)).toBe("a=1&a=1&a=2&a=3&b=2");

    const defaultSigned = signAwsV4Request({
      credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
      method: "GET",
      payloadHash:
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      url: new URL("https://r2.example.invalid/bucket/key"),
    });
    expect(defaultSigned.authorization).toContain("/auto/s3/aws4_request");
  });

  it("validates endpoint URL, HTTPS requirement, bucket name, and credentials", () => {
    expect(
      () =>
        new R2Client({
          bucket: "demo-bucket",
          credentials: { accessKeyId: "ak", secretAccessKey: "sk" },
          endpoint: "not a url",
        }),
    ).toThrow(/not a valid URL/u);

    expect(
      () =>
        new R2Client({
          bucket: "demo-bucket",
          credentials: { accessKeyId: "ak", secretAccessKey: "sk" },
          // eslint-disable-next-line sonarjs/no-clear-text-protocols -- testing HTTPS enforcement
          endpoint: "http://r2.example.invalid",
        }),
    ).toThrow(/must use https/u);

    expect(
      () =>
        new R2Client({
          bucket: "demo-bucket",
          credentials: { accessKeyId: "ak", secretAccessKey: "sk" },
          endpoint: "https://user:pass@r2.example.invalid",
        }),
    ).toThrow(/must not embed credentials/u);

    expect(
      () =>
        new R2Client({
          bucket: "bad/bucket",
          credentials: { accessKeyId: "ak", secretAccessKey: "sk" },
          endpoint: "https://r2.example.invalid",
        }),
    ).toThrow(/non-empty bucket name/u);

    expect(
      () =>
        new R2Client({
          bucket: "demo-bucket",
          credentials: { accessKeyId: "ak\n", secretAccessKey: "sk" },
          endpoint: "https://r2.example.invalid",
        }),
    ).toThrow(/newline/u);

    expect(
      () =>
        new R2Client({
          bucket: "demo-bucket",
          credentials: { accessKeyId: "ak", secretAccessKey: "" },
          endpoint: "https://r2.example.invalid",
        }),
    ).toThrow(/R2_SECRET_ACCESS_KEY/u);
    expect(
      () =>
        new R2Client({
          bucket: "..",
          credentials: { accessKeyId: "ak", secretAccessKey: "sk" },
          endpoint: "https://r2.example.invalid",
        }),
    ).toThrow(/R2_BUCKET/u);
    expect(
      () =>
        new R2Client({
          bucket: "demo-bucket",
          credentials: { accessKeyId: "ak", secretAccessKey: "sk" },
          endpoint: "https://r2.example.invalid",
          requestTimeoutMs: 0,
        }),
    ).toThrow(/requestTimeoutMs/u);
    expect(() => encodeS3Path("demo-bucket", "../other-bucket/obj")).toThrow(
      /dot segments/u,
    );
    expect(() => encodeS3Path("demo-bucket", "a/./b")).toThrow(/dot segments/u);
  });

  it("uploads single-shot and multipart streams atomically and aborts on R2 or upstream errors", async () => {
    const client = new R2Client({
      bucket: "demo-bucket",
      credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
      endpoint: stub.endpoint,
      shouldAllowInsecureLocalhost: true,
    });

    await expect(
      client.uploadStreamAtomically("bad", Readable.from([Buffer.from("x")]), {
        partSize: 0,
      }),
    ).rejects.toThrow(/positive integer/u);

    const single = await client.uploadStreamAtomically(
      "exactis/single.bin",
      Readable.from([Buffer.alloc(0), new Uint8Array([1, 2, 3])]),
    );
    expect(single.mode).toBe("single");
    expect(single.byteLength).toBe(3);
    expect(await client.getObject("exactis/single.bin")).toStrictEqual(
      new Uint8Array([1, 2, 3]),
    );

    const multiPayload = Buffer.alloc(1200, 0x42);
    const multi = await client.uploadStreamAtomically(
      "exactis/multi.bin",
      Readable.from([multiPayload]),
      { partSize: 500 },
    );
    expect(multi.mode).toBe("multipart");
    expect(multi.byteLength).toBe(1200);
    expect(stub.activeMultiparts.size).toBe(0);
    expect(await client.getObject("exactis/multi.bin")).toStrictEqual(
      new Uint8Array(multiPayload),
    );

    const abortsBefore = stub.abortedUploadIds.length;
    stub.setFailUploadPart(2);
    await expect(
      client.uploadStreamAtomically(
        "exactis/fail.bin",
        Readable.from([Buffer.alloc(1200, 0x11)]),
        { partSize: 500 },
      ),
    ).rejects.toThrow(/status 500/u);
    expect(stub.activeMultiparts.size).toBe(0);
    expect(stub.abortedUploadIds).toHaveLength(abortsBefore + 1);

    await expect(
      client.uploadStreamAtomically(
        "exactis/bad-chunk.bin",
        Readable.from(["text-chunk"]),
      ),
    ).rejects.toThrow(/Expected binary Buffer/u);
  });

  it("handles malformed R2 XML/headers and best-effort abort failures cleanly", async () => {
    const missingUploadClient = new R2Client({
      bucket: "demo-bucket",
      credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
      endpoint: "https://r2.example.invalid",
      fetchImpl: async (): Promise<Response> => {
        await Promise.resolve();
        return new Response("<InitiateMultipartUploadResult/>", {
          status: 200,
        });
      },
    });
    await expect(
      missingUploadClient.createMultipartUpload("k"),
    ).rejects.toThrow(/missing UploadId/u);

    const unclosedXmlClient = new R2Client({
      bucket: "demo-bucket",
      credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
      endpoint: "https://r2.example.invalid",
      fetchImpl: async (): Promise<Response> => {
        await Promise.resolve();
        return new Response("<UploadId>abc", { status: 200 });
      },
    });
    await expect(unclosedXmlClient.createMultipartUpload("k")).rejects.toThrow(
      /missing UploadId/u,
    );

    let callIdx = 0;
    let capturedCompleteXml = "";
    let capturedRedirect: RequestRedirect | undefined;
    const customFetch: typeof fetch = async (
      _input,
      init,
    ): Promise<Response> => {
      await Promise.resolve();
      capturedRedirect = init?.redirect;
      callIdx += 1;
      if (callIdx === 1) {
        return new Response(null, { status: 200 });
      }
      if (callIdx === 2) {
        return new Response(null, { status: 200 });
      }
      if (callIdx === 3) {
        capturedCompleteXml = Buffer.from(
          init?.body instanceof Uint8Array ? init.body : new Uint8Array(0),
        ).toString("utf8");
        return new Response("<CompleteMultipartUploadResult/>", {
          headers: { etag: "hdr-etag" },
          status: 200,
        });
      }
      if (callIdx === 4) {
        return new Response("<CompleteMultipartUploadResult/>", {
          status: 200,
        });
      }
      if (callIdx === 5) {
        return new Response("<Error><Code>InternalError</Code></Error>", {
          status: 200,
        });
      }
      if (callIdx === 6) {
        return new Response("<Error></Error>", { status: 200 });
      }
      return new Response("fail", { status: 502, statusText: "" });
    };
    const edgeClient = new R2Client({
      bucket: "demo-bucket",
      credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
      endpoint: "https://r2.example.invalid",
      fetchImpl: customFetch,
    });
    expect(await edgeClient.putObject("k", new Uint8Array([1]))).toStrictEqual({
      etag: "",
    });
    expect(capturedRedirect).toBe("error");
    await expect(
      edgeClient.uploadPart({
        body: new Uint8Array([1]),
        key: "k",
        partNumber: 1,
        uploadId: "u1",
      }),
    ).rejects.toThrow(/missing ETag/u);
    expect(
      await edgeClient.completeMultipartUpload("k", "u1", [
        { etag: '"a&b<c>\'d"', partNumber: 1 },
      ]),
    ).toStrictEqual({ etag: "hdr-etag" });
    expect(capturedCompleteXml).toContain(
      "<ETag>&quot;a&amp;b&lt;c&gt;&apos;d&quot;</ETag>",
    );
    await expect(
      edgeClient.completeMultipartUpload("k", "u1", [
        { etag: "e1", partNumber: 1 },
      ]),
    ).rejects.toThrow(/missing ETag/u);
    await expect(
      edgeClient.completeMultipartUpload("k", "u1", [
        { etag: "e1", partNumber: 1 },
      ]),
    ).rejects.toThrow(/CompleteMultipartUpload failed: InternalError/u);
    await expect(
      edgeClient.completeMultipartUpload("k", "u1", [
        { etag: "e1", partNumber: 1 },
      ]),
    ).rejects.toThrow(/CompleteMultipartUpload failed: unknown/u);
    await expect(edgeClient.getObject("k")).rejects.toThrow(
      /status 502 \(HTTP error\)/u,
    );

    const observedMethods: string[] = [];
    const abortFailingClient = new R2Client({
      bucket: "demo-bucket",
      credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
      endpoint: "https://r2.example.invalid",
      fetchImpl: async (_input, init): Promise<Response> => {
        await Promise.resolve();
        observedMethods.push(init?.method ?? "");
        if (observedMethods.length === 1) {
          return new Response("<UploadId>u-abort</UploadId>", { status: 200 });
        }
        return new Response("err", { status: 503, statusText: "Unavailable" });
      },
    });
    await expect(
      abortFailingClient.uploadStreamAtomically(
        "k",
        Readable.from([Buffer.alloc(20, 1)]),
        { partSize: 10 },
      ),
    ).rejects.toThrow(/status 503/u);
    expect(observedMethods).toStrictEqual(["POST", "PUT", "DELETE"]);
  });
});
