import type { ChildProcess } from "node:child_process";
import type { TestProject } from "vitest/node";

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod";

import { hashPassword } from "@/lib/password";

declare module "vitest" {
  export interface ProvidedContext {
    // Where the server answers: scheme, host and port, no path.
    origin: string;
    // The password the server's hash was made from.
    password: string;
  }
}

// How long `next start` has to answer before the run gives up on it. It
// is ready in well under a second, so this only bounds a server that never
// will be.
const startupLimit = 30_000;

// The id the build gave a server action, read from the manifest next
// build writes, for the tests. A form posting the action carries the id
// in a field React names for it, as the sign-in form does, so a test can
// post the action as such a form would, and find the form that posts it
// in a page's markup.
export async function actionId(name: string): Promise<string> {
  const { node } = z
    .object({
      node: z.record(z.string(), z.object({ exportedName: z.string() })),
    })
    .parse(
      JSON.parse(
        await readFile(".next/server/server-reference-manifest.json", "utf8"),
      ),
    );
  const [id] =
    Object.entries(node).find(([, action]) => action.exportedName === name) ??
    [];
  if (id === undefined) {
    throw new Error(`The build has no server action named ${name}`);
  }
  return id;
}

// Serves the standalone production build for the run and stops it afterwards.
// The build is the one `bun run build` left in .next/standalone, which this
// does not make: CI builds once and runs this against what it built, and
// locally a stale build is served as readily as `bun run start` would serve it.
//
// Each variable the app reads is set or poisoned here rather than inherited,
// because the standalone server loads .env.local and a variable already in the
// environment wins over it. So a developer's own session secret and password
// hash do not decide what the run can sign in with, EXACTIS_USE_LIVE_GCP is
// cleared, and all GCP emulator/ADC/metadata env vars are poisoned so a page
// that queries fails loudly instead of reaching real data.
//
// Anything the server writes to stderr fails the run, as console output
// fails a unit test. Next logs an error it has caught and a request it
// refused there, and a page can still answer 200 after either.
export default async function serve(
  project: TestProject,
): Promise<() => Promise<void>> {
  const password = randomBytes(16).toString("hex");
  const port = await freePort();
  const origin = `http://127.0.0.1:${String(port)}`;
  const server = spawn(process.execPath, [".next/standalone/server.js"], {
    env: serverEnv(await hashPassword(password), port),
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  server.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });

  try {
    await waitUntilServing(server, origin, () => stderr);
  } catch (error) {
    await stop(server);
    throw error;
  }
  project.provide("origin", origin);
  project.provide("password", password);

  return async () => {
    await stop(server);
    if (stderr !== "") {
      throw new Error(
        `standalone server wrote to stderr during the run:\n${stderr}`,
      );
    }
  };
}

// A port nothing is listening on, found by asking the system for one and
// letting it go again.
async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  probe.close();
  await once(probe, "close");
  if (address === null || typeof address === "string") {
    throw new Error("The system did not hand back a TCP port");
  }
  return address.port;
}

// The environment the server runs in: this one, with every variable the app
// reads set or poisoned for the run, all GCP ADC/emulator/metadata paths
// blocked, and NODE_ENV set to production.
function serverEnv(hash: string, port: number): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env["DATABASE_URL"];
  delete env["EXACTIS_USE_LIVE_GCP"];
  env["APP_PASSWORD_HASH"] = hash;
  env["EXACTIS_PORTFOLIO_BUCKET"] = "demo-e2e-invalid";
  env["FIRESTORE_EMULATOR_HOST"] = "127.0.0.1:1";
  env["GCE_METADATA_HOST"] = "127.0.0.1:1";
  env["GOOGLE_APPLICATION_CREDENTIALS"] = "/nonexistent/e2e-blocked.json";
  env["GOOGLE_CLOUD_PROJECT"] = "demo-e2e-invalid";
  env["HOSTNAME"] = "127.0.0.1";
  env["HOUSE_PRICE_REGION"] = "e2e-invalid";
  env.NODE_ENV = "production";
  env["PORT"] = String(port);
  env["SESSION_PASSWORD"] = randomBytes(32).toString("hex");
  env["STORAGE_EMULATOR_HOST"] = "http://127.0.0.1:1";
  return env;
}

async function stop(server: ChildProcess): Promise<void> {
  if (server.exitCode !== null || server.signalCode !== null) {
    return;
  }
  const exited = once(server, "exit");
  server.kill("SIGTERM");
  await exited;
}

// Polls until the server answers anything at all, and fails by name if it
// exits first, which is what a missing build looks like.
async function waitUntilServing(
  server: ChildProcess,
  origin: string,
  stderr: () => string,
): Promise<void> {
  const deadline = Date.now() + startupLimit;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      throw new Error(
        `standalone server exited with ${String(server.exitCode)}. Run bun run build first if there is no build.\n${stderr()}`,
      );
    }
    try {
      await fetch(`${origin}/login`);
      return;
    } catch {
      await sleep(100);
    }
  }
  throw new Error(
    `standalone server did not answer within ${String(startupLimit)}ms\n${stderr()}`,
  );
}
