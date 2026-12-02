import { NextRequest, NextResponse } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  localize: vi.fn(),
  createClient: vi.fn(),
}));
vi.mock("next-intl/middleware", () => ({
  default: () => mocks.localize,
}));
vi.mock("@/i18n/routing", () => ({
  routing: {},
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocks.createClient,
}));

import proxy from "../../src/proxy";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  mocks.localize.mockReset();
  mocks.createClient.mockReset();
});

describe("locale and session proxy", () => {
  it("keeps the public shell independent of Supabase while accounts are disabled", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_ACCOUNTS", "false");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "local-test-key");
    const localized = NextResponse.next();
    mocks.localize.mockReturnValue(localized);
    expect(await proxy(new NextRequest("http://localhost/en"))).toBe(localized);
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it.each([undefined, "true"])(
    "forwards refreshed cookies with the account switch set to %s",
    async (enabled) => {
      vi.stubEnv("NEXT_PUBLIC_ENABLE_ACCOUNTS", enabled);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "local-test-key");
      mocks.localize.mockImplementation((request: NextRequest) =>
        NextResponse.next({ request: { headers: request.headers } }),
      );
      mocks.createClient.mockImplementation(
        (request: NextRequest, response: NextResponse) => ({
          auth: {
            getClaims: async () => {
              request.cookies.set("session", "refreshed");
              response.cookies.set("session", "refreshed", { httpOnly: true });
              response.headers.set("cache-control", "private, no-store");
              return { error: null };
            },
          },
        }),
      );
      const response = await proxy(new NextRequest("http://localhost/en"));
      expect(response.cookies.get("session")?.value).toBe("refreshed");
      expect(response.headers.get("x-middleware-request-cookie")).toContain(
        "session=refreshed",
      );
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    },
  );
});
