import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSupabaseServerClient } from "../../src/lib/supabase/server";

vi.mock("server-only", () => ({}));
vi.mock("@supabase/ssr", () => ({ createServerClient: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("Supabase server client", () => {
  it("fails explicitly when public configuration is missing", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
    expect(() =>
      createSupabaseServerClient(
        new NextRequest("http://localhost:3000"),
        NextResponse.next(),
      ),
    ).toThrow("publishable key");
  });

  it("forwards refreshed cookies and cache-protection headers", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "test-publishable-key");
    const request = new NextRequest("http://localhost:3000");
    const response = NextResponse.next();
    createSupabaseServerClient(request, response);

    const options = vi.mocked(createServerClient).mock.calls[0][2];
    const setAll = options?.cookies?.setAll;
    if (!setAll) throw new Error("Missing Supabase cookie writer.");
    await setAll(
      [
        {
          name: "test-session",
          value: "test-value",
          options: { httpOnly: true },
        },
      ],
      {
        "Cache-Control": "private, no-store",
        Pragma: "no-cache",
        Expires: "0",
      },
    );

    expect(request.cookies.get("test-session")?.value).toBe("test-value");
    expect(response.cookies.get("test-session")).toMatchObject({
      value: "test-value",
      httpOnly: true,
    });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("pragma")).toBe("no-cache");
  });
});
