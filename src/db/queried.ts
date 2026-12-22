import * as z from "zod";

// Keeps only the error code, scrubbed message, and optional nested network
// cause code from a Firestore gRPC ServiceError or GCS ApiError. Everything
// else (gRPC details/metadata, GCS response/headers/errors, document
// payloads, and raw bytes) is dropped before a failure can reach server logs.
const storeFailure = z.object({
  cause: z
    .object({ code: z.union([z.number(), z.string()]) })
    .optional()
    .catch(undefined),
  code: z.union([z.number(), z.string()]),
  message: z.string().transform(scrub),
});

// Runs a Firestore or GCS store operation and rewrites any failure into a
// sanitized Error carrying only the fixed operation name, status/errno code,
// and a message stripped of URLs and GCP resource paths.
export async function queried<TResult>(
  operation: string,
  work: PromiseLike<TResult>,
): Promise<TResult> {
  try {
    return await work;
  } catch (error: unknown) {
    const kept = storeFailure.safeParse(error);
    if (!kept.success) {
      throw new Error(
        `Failed store operation: ${operation}, in no shape a store failure takes`,
      );
    }
    const { cause, code, message } = kept.data;
    throw new Error(`Failed store operation: ${operation}`, {
      cause: cause === undefined ? { code, message } : { cause, code, message },
    });
  }
}

// Strips URLs and GCP resource paths from a driver error message so project
// ids, database names, bucket/object paths, and embedded credentials never
// appear in logs.
function scrub(words: string): string {
  return words
    .split(/(\s+)/u)
    .map((word) => {
      if (word.includes("://")) {
        return "[a URL]";
      }
      if (
        /(?:^|["'(])(?:projects|databases|documents|buckets|objects|streams|branches|portfolio)\//u.test(
          word,
        )
      ) {
        return "[a resource]";
      }
      return word;
    })
    .join("");
}
