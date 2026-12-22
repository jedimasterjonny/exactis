// @vitest-environment node
import { describe, expect, it } from "vitest";

import { queried } from "./queried";

describe("queried", () => {
  it("returns the value an operation resolves to", async () => {
    await expect(
      queried("household.readLatest", Promise.resolve("kept")),
    ).resolves.toBe("kept");
  });

  it("sanitizes Firestore gRPC ServiceErrors by scrubbing resource paths and dropping details and metadata", async () => {
    const grpcFailure = Object.assign(
      new Error(
        "7 PERMISSION_DENIED: Missing permissions on projects/example-project/databases/(default)/documents/household_versions/0000000001",
      ),
      {
        code: 7,
        details: "sensitive payload details",
        metadata: { authorization: "Bearer secret" },
      },
    );

    await expect(
      queried("household.keepAfter", Promise.reject(grpcFailure)),
    ).rejects.toStrictEqual(
      new Error("Failed store operation: household.keepAfter", {
        cause: {
          code: 7,
          message: "7 PERMISSION_DENIED: Missing permissions on [a resource]",
        },
      }),
    );
  });

  it("sanitizes GCS ApiErrors by scrubbing URLs and object paths and dropping raw response headers and bodies", async () => {
    const gcsFailure = Object.assign(
      new Error(
        "Request to https://storage.googleapis.com/upload/storage/v1/b/bucket/o failed for 'portfolio/0000000001-u.portfolio'",
      ),
      {
        code: 412,
        errors: [{ domain: "global", message: "raw error body" }],
        response: {
          body: "secret bytes",
          headers: { authorization: "secret" },
        },
      },
    );

    await expect(
      queried("portfolio.upload", Promise.reject(gcsFailure)),
    ).rejects.toStrictEqual(
      new Error("Failed store operation: portfolio.upload", {
        cause: {
          code: 412,
          message: "Request to [a URL] failed for [a resource]",
        },
      }),
    );
  });

  it("keeps the nested network cause code while dropping everything else on the cause", async () => {
    const netFailure = Object.assign(new Error("connect failed"), {
      cause: Object.assign(new Error("getaddrinfo ENOTFOUND host.internal"), {
        code: "ENOTFOUND",
        hostname: "host.internal",
      }),
      code: "ECONNREFUSED",
    });

    await expect(
      queried("portfolio.download", Promise.reject(netFailure)),
    ).rejects.toStrictEqual(
      new Error("Failed store operation: portfolio.download", {
        cause: {
          cause: { code: "ENOTFOUND" },
          code: "ECONNREFUSED",
          message: "connect failed",
        },
      }),
    );
  });

  it("rewrites unrecognized failure shapes without leaking their message or properties", async () => {
    await expect(
      queried(
        "household.readLatest",
        Promise.reject(new Error("raw internal error with secret")),
      ),
    ).rejects.toStrictEqual(
      new Error(
        "Failed store operation: household.readLatest, in no shape a store failure takes",
      ),
    );
  });
});
