import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

const PUBLIC_PATHS = ["/login", "/fonts", "/api/collect", "/t.js", "/r"];

export async function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;
  // Every API route checks the session itself, and public paths need none, so asking here as well only adds waiting.
  if (path.startsWith("/api/") || PUBLIC_PATHS.some((p) => path === p || path.startsWith(p + "/"))) return NextResponse.next({ request });
  let response = NextResponse.next({ request });
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (list) => {
          list.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          list.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        },
      },
    },
  );
  // Verifies the token's signature (without a call to Supabase when the project uses signing keys) and refreshes the
  // session cookie. This only decides the redirect: pages and API routes still verify the user with Supabase Auth.
  const { data } = await supabase.auth.getClaims();
  if (!data) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
