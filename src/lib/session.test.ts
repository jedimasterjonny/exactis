// @vitest-environment node
import { sealData } from "iron-session";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  endSession,
  hasSession,
  requireSession,
  startSession,
} from "./session";

type CookieJar = Awaited<ReturnType<typeof cookies>>;

const password = "a session password of at least thirty-two characters";

// A request's cookie jar: what the browser sent, and what the server
// writes back, kept apart so a test can see one without the other.
const sent = new Map<string, string>();
const jar = {
  delete: vi.fn<CookieJar["delete"]>(),
  get: vi.fn<CookieJar["get"]>(),
  set: vi.fn<CookieJar["set"]>(),
};

// Starts a session, and sends its seal back as the browser would.
async function signIn(): Promise<void> {
  await startSession();
  const [name, seal] = jar.set.mock.lastCall ?? [];
  if (typeof name === "string" && typeof seal === "string") {
    sent.set(name, seal);
  }
}

describe("session", () => {
  beforeEach(() => {
    sent.clear();
    vi.mocked(cookies, { partial: true }).mockResolvedValue(jar);
    jar.get.mockImplementation((arg) => {
      const name = typeof arg === "string" ? arg : arg.name;
      const value = sent.get(name);
      return value === undefined ? undefined : { name, value };
    });
    vi.mocked(redirect).mockImplementation(() => {
      throw new Error("redirected");
    });
    vi.stubEnv("APP_PASSWORD_HASH", "the password's hash");
    vi.stubEnv("SESSION_PASSWORD", password);
  });

  it("is absent without a cookie, and forged or foreign seals unseal to nothing", async () => {
    expect(await hasSession()).toBe(false);

    sent.set("exactis_session", "not-a-seal");

    expect(await hasSession()).toBe(false);

    sent.set(
      "exactis_session",
      await sealData(
        { signedInAt: 1 },
        { password: "some other deployment's password, also long enough" },
      ),
    );

    expect(await hasSession()).toBe(false);
  });

  it("refuses by name a secret too short to seal with, rather than reading every seal as none", async () => {
    sent.set(
      "exactis_session",
      await sealData({ signedInAt: 1 }, { password }),
    );
    vi.stubEnv("SESSION_PASSWORD", password.slice(0, 31));

    await expect(hasSession()).rejects.toThrow(
      "SESSION_PASSWORD is shorter than 32 characters",
    );
    await expect(startSession()).rejects.toThrow(
      "SESSION_PASSWORD is shorter than 32 characters",
    );
  });

  it("honours a seal only while the password it was made under holds, and none made before seals said which", async () => {
    sent.set(
      "exactis_session",
      await sealData({ signedInAt: Date.now() }, { password }),
    );

    expect(await hasSession()).toBe(false);

    await signIn();

    expect(await hasSession()).toBe(true);

    vi.stubEnv("APP_PASSWORD_HASH", "the next password's hash");

    expect(await hasSession()).toBe(false);
  });

  it("starts a session the same deployment then honours, under the __Host- name in production", async () => {
    vi.stubEnv("NODE_ENV", "production");

    await startSession();

    expect(jar.set).toHaveBeenCalledExactlyOnceWith(
      "__Host-exactis_session",
      expect.stringMatching(/^Fe26\.2/),
      {
        httpOnly: true,
        maxAge: 604800,
        path: "/",
        sameSite: "lax",
        secure: true,
      },
    );

    const [, seal = ""] = jar.set.mock.calls[0] ?? [];
    sent.set("exactis_session", seal);

    expect(await hasSession()).toBe(false);

    sent.set("__Host-exactis_session", seal);

    expect(await hasSession()).toBe(true);
  });

  it("sends the cookie over plain HTTP outside production, under its bare name", async () => {
    vi.stubEnv("NODE_ENV", "development");

    await startSession();

    expect(jar.set).toHaveBeenCalledWith(
      "exactis_session",
      expect.any(String),
      expect.objectContaining({ secure: false }),
    );
  });

  it("ends a session by deleting the cookie with the attributes it was set with", async () => {
    await endSession();
    vi.stubEnv("NODE_ENV", "production");
    await endSession();

    expect(jar.delete.mock.calls).toStrictEqual([
      [
        {
          httpOnly: true,
          name: "exactis_session",
          path: "/",
          sameSite: "lax",
          secure: false,
        },
      ],
      [
        {
          httpOnly: true,
          name: "__Host-exactis_session",
          path: "/",
          sameSite: "lax",
          secure: true,
        },
      ],
    ]);
  });

  it("requires a session by redirecting to the login screen without one", async () => {
    await expect(requireSession()).rejects.toThrow("redirected");
    expect(redirect).toHaveBeenCalledExactlyOnceWith("/login");

    await signIn();

    await expect(requireSession()).resolves.toBeUndefined();
    expect(redirect).toHaveBeenCalledTimes(1);
  });
});
