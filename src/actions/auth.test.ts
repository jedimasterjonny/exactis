// @vitest-environment node
import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { closeScenario } from "@/lib/scenario";
import { endSession, startSession } from "@/lib/session";

import { signIn, signOut } from "./auth";

// Precomputed scrypt hash of the fictional test password "correct horse", so
// importing the suite does not pay a derivation before verification runs.
const hash =
  "scrypt:N=131072,r=8,p=1:65d4c9a8f335634375dc6a265ac0e8fe:3c35a2a5494c1b881e7cfe2c422585a73c6867a757ec83d5a5fffb8ffa762e0ebd141118885bb6b4f737c21c060de4b3ebda9033429e5c6f9696cd4a06f34438";

function form(password?: string): FormData {
  const data = new FormData();
  if (password !== undefined) {
    data.set("password", password);
  }
  return data;
}

describe("signIn", () => {
  beforeEach(() => {
    vi.stubEnv("APP_PASSWORD_HASH", hash);
    vi.mocked(startSession).mockResolvedValue(undefined);
    vi.mocked(redirect).mockImplementation(() => {
      throw new Error("redirected");
    });
  });

  it("turns a wrong or missing password away without a session", async () => {
    expect(await signIn({}, form("wrong horse"))).toStrictEqual({
      error: "That is not the password.",
    });
    expect(await signIn({}, form())).toStrictEqual({
      error: "That is not the password.",
    });
    expect(startSession).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });

  it("starts the session on the right password and goes to the dashboard", async () => {
    await expect(signIn({}, form("correct horse"))).rejects.toThrow(
      "redirected",
    );
    expect(startSession).toHaveBeenCalledOnce();
    expect(redirect).toHaveBeenCalledExactlyOnceWith("/");
  });
});

describe("signOut", () => {
  beforeEach(() => {
    vi.mocked(closeScenario).mockResolvedValue(undefined);
    vi.mocked(endSession).mockResolvedValue(undefined);
    vi.mocked(redirect).mockImplementation(() => {
      throw new Error("redirected");
    });
  });

  it("ends the session, closes any scenario open and goes to the login screen", async () => {
    await expect(signOut()).rejects.toThrow("redirected");
    expect(endSession).toHaveBeenCalledOnce();
    expect(closeScenario).toHaveBeenCalledOnce();
    expect(redirect).toHaveBeenCalledExactlyOnceWith("/login");
  });
});
