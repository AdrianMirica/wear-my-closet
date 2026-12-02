import { isAuthSessionMissingError } from "@supabase/supabase-js";
import createMiddleware from "next-intl/middleware";
import { NextResponse, type NextRequest } from "next/server";
import { routing } from "@/i18n/routing";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const localize = createMiddleware(routing);

export default async function proxy(request: NextRequest) {
  if (
    process.env.NEXT_PUBLIC_ENABLE_ACCOUNTS === "false" ||
    !process.env.NEXT_PUBLIC_SUPABASE_URL ||
    !process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  ) {
    return localize(request);
  }

  const sessionResponse = NextResponse.next();
  const supabase = createSupabaseServerClient(request, sessionResponse);
  try {
    const { error } = await supabase.auth.getClaims();
    if (error && !isAuthSessionMissingError(error)) {
      console.error("Could not verify or refresh the account session.");
    }
  } catch {
    console.error("Could not verify or refresh the account session.");
  }

  const response = localize(request);
  for (const cookie of sessionResponse.cookies.getAll()) {
    response.cookies.set(cookie);
  }
  for (const name of ["cache-control", "expires", "pragma"]) {
    const value = sessionResponse.headers.get(name);
    if (value) response.headers.set(name, value);
  }
  return response;
}

export const config = {
  matcher: ["/((?!api|trpc|_next|_vercel|.*\\..*).*)"],
};
