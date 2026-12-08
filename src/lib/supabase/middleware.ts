import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // getClaims は JWT を手元で検証する（非対称鍵のため Auth サーバーへの往復が不要）
  const { data: claimsData } = await supabase.auth.getClaims();
  const user = claimsData?.claims;

  // 認証不要なパス
  const publicPaths = ["/", "/login", "/register", "/api/mail/receive", "/api/auth/register", "/auth/callback"];
  const isPublic = publicPaths.some(
    (p) => request.nextUrl.pathname === p || request.nextUrl.pathname.startsWith("/api/mail/")
  ) || request.nextUrl.pathname.startsWith("/api/import/microsoft/callback")
    || request.nextUrl.pathname.startsWith("/api/import/google/callback");

  if (!user && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }

  return supabaseResponse;
}
