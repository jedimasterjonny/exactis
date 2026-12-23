import type { Readable } from "node:stream";

import { createHash, createHmac } from "node:crypto";

import { toBuffer, toIsolatedUint8Array } from "@/backup/codec";

// Lightweight zero-dependency AWS SigV4 signer and Cloudflare R2 S3 client.
//
// Design properties:
//   - Path-style URLs (`${endpoint}/${bucket}/${key}`) with REGION="auto", SERVICE="s3"
//   - Strict RFC 3986 percent-encoding (including !'()*) and sorted canonical query string
//   - Exact `x-amz-content-sha256` payload digest on every PUT and UploadPart
//   - Atomic single-shot PUT for objects <= partSize; automatic Multipart Upload
//     with guaranteed AbortMultipartUpload on any upstream/network error so zero
//     partial objects and zero stranded parts land in R2.

const r2Region = "auto";
const r2Service = "s3";
const defaultPartSizeBytes = 16 * 1024 * 1024; // 16 MiB (S3 min is 5 MiB)
const defaultRequestTimeoutMs = 60_000;

export type HttpMethod = "DELETE" | "GET" | "HEAD" | "POST" | "PUT";

export interface R2ClientConfig {
  readonly bucket: string;
  readonly credentials: SigV4Credentials;
  readonly endpoint: string;
  readonly fetchImpl?: typeof fetch;
  readonly requestTimeoutMs?: number;
  readonly shouldAllowInsecureLocalhost?: boolean;
}

export interface R2UploadResult {
  readonly byteLength: number;
  readonly etag: string;
  readonly key: string;
  readonly mode: "multipart" | "single";
}

export interface SigV4Credentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

export interface SigV4SignedHeaders {
  readonly amzDate: string;
  readonly authorization: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly payloadHash: string;
}

export interface SigV4SignInput {
  readonly credentials: SigV4Credentials;
  readonly headers?: Readonly<Record<string, string>>;
  readonly method: HttpMethod;
  readonly now?: Date;
  readonly payloadHash: string;
  readonly region?: string;
  readonly service?: string;
  readonly url: URL;
}

interface MultipartPart {
  readonly etag: string;
  readonly partNumber: number;
}

export class R2Client {
  private readonly bucket: string;
  private readonly credentials: SigV4Credentials;
  private readonly endpoint: URL;
  private readonly fetchImpl: typeof fetch;
  private readonly requestTimeoutMs: number;

  public constructor(config: R2ClientConfig) {
    this.endpoint = validateEndpoint(
      config.endpoint,
      config.shouldAllowInsecureLocalhost === true,
    );
    const trimmedBucket = config.bucket.trim();
    if (
      trimmedBucket === "" ||
      trimmedBucket === "." ||
      trimmedBucket === ".." ||
      trimmedBucket.includes("/")
    ) {
      throw new Error("R2_BUCKET must be a non-empty bucket name");
    }
    this.bucket = trimmedBucket;
    this.credentials = {
      accessKeyId: validateCredential(
        "R2_ACCESS_KEY_ID",
        config.credentials.accessKeyId,
      ),
      secretAccessKey: validateCredential(
        "R2_SECRET_ACCESS_KEY",
        config.credentials.secretAccessKey,
      ),
    };
    this.fetchImpl = config.fetchImpl ?? fetch;
    const timeoutMs = config.requestTimeoutMs ?? defaultRequestTimeoutMs;
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
      throw new Error("requestTimeoutMs must be a positive integer");
    }
    this.requestTimeoutMs = timeoutMs;
  }

  public async abortMultipartUpload(
    key: string,
    uploadId: string,
  ): Promise<void> {
    const url = this.buildObjectUrl(key, { uploadId });
    const res = await this.signedFetch({ method: "DELETE", url });
    await cancelResponseBody(res);
  }

  public async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: readonly MultipartPart[],
  ): Promise<{ readonly etag: string }> {
    const url = this.buildObjectUrl(key, { uploadId });
    const partsXml = parts
      .map(
        (part) =>
          `<Part><PartNumber>${String(part.partNumber)}</PartNumber><ETag>${xmlEscape(part.etag)}</ETag></Part>`,
      )
      .join("");
    const body = Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUpload>${partsXml}</CompleteMultipartUpload>`,
      "utf8",
    );
    const res = await this.signedFetch({
      body,
      extraHeaders: { "content-type": "application/xml" },
      method: "POST",
      url,
    });
    const xml = await res.text();
    if (xml.includes("<Error>")) {
      const code = extractXmlTag(xml, "Code") ?? "unknown";
      throw new Error(`R2 CompleteMultipartUpload failed: ${code}`);
    }
    const etag = extractXmlTag(xml, "ETag") ?? res.headers.get("etag") ?? "";
    if (etag === "") {
      throw new Error("R2 CompleteMultipartUpload response missing ETag");
    }
    return { etag };
  }

  public async createMultipartUpload(
    key: string,
    contentType = "application/octet-stream",
  ): Promise<string> {
    const url = this.buildObjectUrl(key, { uploads: "" });
    const res = await this.signedFetch({
      body: new Uint8Array(0),
      extraHeaders: { "content-type": contentType },
      method: "POST",
      url,
    });
    const xml = await res.text();
    const uploadId = extractXmlTag(xml, "UploadId");
    if (uploadId === null || uploadId === "") {
      throw new Error("R2 CreateMultipartUpload response missing UploadId");
    }
    return uploadId;
  }

  public async getObject(key: string): Promise<Uint8Array<ArrayBuffer>> {
    const url = this.buildObjectUrl(key);
    const res = await this.signedFetch({ method: "GET", url });
    const arrayBuffer = await res.arrayBuffer();
    return toIsolatedUint8Array(new Uint8Array(arrayBuffer));
  }

  public async putObject(
    key: string,
    body: Uint8Array,
    contentType = "application/octet-stream",
  ): Promise<{ readonly etag: string }> {
    const url = this.buildObjectUrl(key);
    const res = await this.signedFetch({
      body,
      extraHeaders: { "content-type": contentType },
      method: "PUT",
      url,
    });
    const etag = res.headers.get("etag") ?? "";
    await cancelResponseBody(res);
    return { etag };
  }

  public async uploadPart(params: {
    readonly body: Uint8Array;
    readonly key: string;
    readonly partNumber: number;
    readonly uploadId: string;
  }): Promise<string> {
    const url = this.buildObjectUrl(params.key, {
      partNumber: String(params.partNumber),
      uploadId: params.uploadId,
    });
    const res = await this.signedFetch({
      body: params.body,
      method: "PUT",
      url,
    });
    const etag = res.headers.get("etag");
    await cancelResponseBody(res);
    if (etag === null || etag === "") {
      throw new Error(
        `R2 UploadPart ${String(params.partNumber)} response missing ETag`,
      );
    }
    return etag;
  }

  // Streams a Readable into R2 without ever committing a partial object:
  //   - <= partSize: buffers into one atomic single-shot PUT (zero requests
  //     sent if upstream errors before EOF)
  //   - > partSize: streams chunks via Multipart Upload, calling
  //     AbortMultipartUpload in catch on ANY upstream or R2 failure.
  public async uploadStreamAtomically(
    key: string,
    source: Readable,
    options: { readonly contentType?: string; readonly partSize?: number } = {},
  ): Promise<R2UploadResult> {
    const partSize = options.partSize ?? defaultPartSizeBytes;
    const contentType = options.contentType ?? "application/octet-stream";
    if (!Number.isInteger(partSize) || partSize <= 0) {
      throw new Error("partSize must be a positive integer");
    }

    let uploadId: null | string = null;
    const uploadedParts: MultipartPart[] = [];
    const pendingChunks: Buffer[] = [];
    let pendingLength = 0;
    let totalBytes = 0;

    const drainFullPart = (): Buffer => {
      const combined = Buffer.concat(pendingChunks, pendingLength);
      const part = combined.subarray(0, partSize);
      const remainder = Buffer.from(combined.subarray(partSize));
      pendingChunks.length = 0;
      pendingChunks.push(remainder);
      pendingLength = remainder.byteLength;
      return part;
    };

    try {
      for await (const rawChunk of source) {
        const chunk = toChunkBuffer(rawChunk);
        if (chunk.byteLength === 0) {
          continue;
        }
        pendingChunks.push(chunk);
        pendingLength += chunk.byteLength;
        totalBytes += chunk.byteLength;

        while (pendingLength > partSize) {
          uploadId ??= await this.createMultipartUpload(key, contentType);
          const partBuf = drainFullPart();
          const partNumber = uploadedParts.length + 1;
          const etag = await this.uploadPart({
            body: partBuf,
            key,
            partNumber,
            uploadId,
          });
          uploadedParts.push({ etag, partNumber });
        }
      }

      if (uploadId === null) {
        const full = Buffer.concat(pendingChunks, pendingLength);
        const { etag } = await this.putObject(key, full, contentType);
        return { byteLength: totalBytes, etag, key, mode: "single" };
      }

      const finalPart = Buffer.concat(pendingChunks, pendingLength);
      const partNumber = uploadedParts.length + 1;
      const finalEtag = await this.uploadPart({
        body: finalPart,
        key,
        partNumber,
        uploadId,
      });
      uploadedParts.push({ etag: finalEtag, partNumber });

      const { etag } = await this.completeMultipartUpload(
        key,
        uploadId,
        uploadedParts,
      );
      return { byteLength: totalBytes, etag, key, mode: "multipart" };
    } catch (error: unknown) {
      if (uploadId !== null) {
        try {
          await this.abortMultipartUpload(key, uploadId);
        } catch {
          // Preserve original upstream/upload failure while attempting best-effort abort.
        }
      }
      throw error;
    }
  }

  private buildObjectUrl(
    key: string,
    query?: Readonly<Record<string, string>>,
  ): URL {
    const url = new URL(this.endpoint.toString());
    url.pathname = encodeS3Path(this.bucket, key);
    url.search = "";
    if (query !== undefined) {
      for (const [paramKey, paramValue] of Object.entries(query)) {
        url.searchParams.append(paramKey, paramValue);
      }
    }
    return url;
  }

  private async signedFetch(params: {
    readonly body?: Uint8Array;
    readonly extraHeaders?: Readonly<Record<string, string>>;
    readonly method: HttpMethod;
    readonly url: URL;
  }): Promise<Response> {
    const payloadBuf = params.body ?? new Uint8Array(0);
    const payloadHash = createHash("sha256")
      .update(toBuffer(payloadBuf))
      .digest("hex");
    const signed = signAwsV4Request({
      credentials: this.credentials,
      ...(params.extraHeaders === undefined
        ? {}
        : { headers: params.extraHeaders }),
      method: params.method,
      payloadHash,
      url: params.url,
    });

    const headersToSend: Record<string, string> = {};
    for (const [headerKey, headerVal] of Object.entries(signed.headers)) {
      if (headerKey !== "host") {
        headersToSend[headerKey] = headerVal;
      }
    }

    const res = await this.fetchImpl(params.url, {
      ...(params.body === undefined
        ? {}
        : { body: toIsolatedUint8Array(params.body) }),
      headers: headersToSend,
      method: params.method,
      redirect: "error",
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    if (!res.ok) {
      const statusText = res.statusText || "HTTP error";
      await cancelResponseBody(res);
      throw new Error(
        `R2 ${params.method} failed with status ${String(res.status)} (${statusText})`,
      );
    }
    return res;
  }
}

export function buildCanonicalQueryString(
  searchParams: URLSearchParams,
): string {
  const pairs: { readonly key: string; readonly value: string }[] = [];
  for (const [key, value] of searchParams.entries()) {
    pairs.push({ key: encodeRfc3986(key), value: encodeRfc3986(value) });
  }
  pairs.sort((left, right) => {
    if (left.key !== right.key) {
      return left.key < right.key ? -1 : 1;
    }
    if (left.value !== right.value) {
      return left.value < right.value ? -1 : 1;
    }
    return 0;
  });
  return pairs.map((pair) => `${pair.key}=${pair.value}`).join("&");
}

export function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replaceAll(
    /[!'()*]/gu,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function encodeS3Path(bucket: string, key?: string): string {
  const encodedBucket = encodeRfc3986(bucket);
  if (key === undefined || key === "") {
    return `/${encodedBucket}`;
  }
  const segments = key.split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) {
    throw new Error("R2 object key must not contain dot segments");
  }
  const encodedKey = segments
    .map((segment) => encodeRfc3986(segment))
    .join("/");
  return `/${encodedBucket}/${encodedKey}`;
}

export function signAwsV4Request(input: SigV4SignInput): SigV4SignedHeaders {
  const region = input.region ?? r2Region;
  const service = input.service ?? r2Service;
  const { amzDate, dateStamp } = formatAmzDate(input.now ?? new Date());

  const headerMap = new Map<string, string>([
    ["host", input.url.host],
    ["x-amz-content-sha256", input.payloadHash],
    ["x-amz-date", amzDate],
  ]);

  if (input.headers !== undefined) {
    for (const [rawKey, rawVal] of Object.entries(input.headers)) {
      headerMap.set(
        rawKey.toLowerCase().trim(),
        rawVal.trim().replaceAll(/\s+/gu, " "),
      );
    }
  }

  const sortedEntries = [...headerMap.entries()].sort(([left], [right]) =>
    left < right ? -1 : 1,
  );
  const canonicalHeaders = `${sortedEntries
    .map(([key, value]) => `${key}:${value}`)
    .join("\n")}\n`;
  const signedHeaders = sortedEntries.map(([key]) => key).join(";");

  const canonicalUri = input.url.pathname;
  const canonicalQuery = buildCanonicalQueryString(input.url.searchParams);

  const canonicalRequest = [
    input.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join("\n");

  const canonicalHash = createHash("sha256")
    .update(canonicalRequest, "utf8")
    .digest("hex");
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    canonicalHash,
  ].join("\n");

  const kDate = hmacSha256(
    `AWS4${input.credentials.secretAccessKey}`,
    dateStamp,
  );
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning)
    .update(stringToSign, "utf8")
    .digest("hex");

  const authorization = `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const outHeaders: Record<string, string> = Object.fromEntries(headerMap);
  outHeaders["authorization"] = authorization;

  return {
    amzDate,
    authorization,
    headers: outHeaders,
    payloadHash: input.payloadHash,
  };
}

async function cancelResponseBody(res: Response): Promise<void> {
  await res.body?.cancel();
}

function extractXmlTag(xml: string, tag: string): null | string {
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  const start = xml.indexOf(open);
  if (start === -1) {
    return null;
  }
  const end = xml.indexOf(close, start + open.length);
  if (end === -1) {
    return null;
  }
  return xml.slice(start + open.length, end).trim();
}

function formatAmzDate(date: Date): {
  readonly amzDate: string;
  readonly dateStamp: string;
} {
  const yyyy = String(date.getUTCFullYear()).padStart(4, "0");
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mi = String(date.getUTCMinutes()).padStart(2, "0");
  const ss = String(date.getUTCSeconds()).padStart(2, "0");
  return {
    amzDate: `${yyyy}${mm}${dd}T${hh}${mi}${ss}Z`,
    dateStamp: `${yyyy}${mm}${dd}`,
  };
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function toChunkBuffer(rawChunk: unknown): Buffer {
  if (Buffer.isBuffer(rawChunk)) {
    return rawChunk;
  }
  if (rawChunk instanceof Uint8Array) {
    return toBuffer(rawChunk);
  }
  throw new Error("Expected binary Buffer or Uint8Array stream chunk");
}

function validateCredential(name: string, value: string): string {
  if (value === "" || /[\r\n]/u.test(value)) {
    throw new Error(`${name} is empty or contains invalid newline characters`);
  }
  return value;
}

function validateEndpoint(
  rawEndpoint: string,
  shouldAllowInsecureLocalhost: boolean,
): URL {
  let url: URL;
  try {
    url = new URL(rawEndpoint);
  } catch {
    throw new Error("R2_ENDPOINT is not a valid URL");
  }
  const isLocal = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (
    url.protocol !== "https:" &&
    !(shouldAllowInsecureLocalhost && isLocal && url.protocol === "http:")
  ) {
    throw new Error("R2_ENDPOINT must use https://");
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("R2_ENDPOINT must not embed credentials");
  }
  return url;
}

function xmlEscape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
