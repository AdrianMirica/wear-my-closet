import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/features/auth/server/http", async () => {
  return import("../../src/features/auth/server/http");
});
vi.mock("@/features/auth/recovery", async () => {
  return import("../../src/features/auth/recovery");
});

import { POST as recover } from "../../src/app/api/auth/recover/route";
import { POST as changePassword } from "../../src/app/api/auth/change-required-password/route";
import { POST as rotateCode } from "../../src/app/api/auth/rotate-recovery-code/route";
import { POST as deleteAccount } from "../../src/app/api/auth/delete-account/route";

const endpoints = [
  ["recovery", recover, 400],
  ["password change", changePassword, 401],
  ["code rotation", rotateCode, 401],
  ["account deletion", deleteAccount, 400],
] as const;

function request() {
  return new Request("http://localhost/api/auth/test", {
    method: "POST",
    headers: { "x-forwarded-for": "127.0.0.1" },
    body: "{}",
  });
}

beforeEach(() => {
  vi.stubEnv("ENABLE_PASSWORD_RECOVERY", undefined);
  vi.stubEnv("VERCEL", "1");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "local-test-key");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "local-test-service-key");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("account endpoint activation", () => {
  it.each(endpoints)(
    "%s is enabled by default and validates requests",
    async (_name, post, status) => {
      const response = await post(request());
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("no-store");
    },
  );

  it.each(endpoints)(
    "%s can still be explicitly disabled",
    async (_name, post) => {
      vi.stubEnv("ENABLE_PASSWORD_RECOVERY", "false");
      const response = await post(request());
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ status: "unavailable" });
    },
  );

  it("keeps recovery unavailable and reports missing server credentials", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await recover(request());
    expect(response.status).toBe(503);
    expect(logged).toHaveBeenCalledWith("Password recovery is not configured.");
  });
});
