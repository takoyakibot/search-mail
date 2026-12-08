import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/server";
import { createSupabaseServer } from "@/lib/supabase/auth-server";
import { parseSearchQuery, escapeLikePattern } from "@/lib/search/parse-query";

const VALID_SCOPES = ["all", "subject", "subject_body", "sender"] as const;
type Scope = (typeof VALID_SCOPES)[number];

export async function GET(request: NextRequest) {
  // 検索の遅さ調査用: 各段階の所要時間を Vercel のログと Server-Timing ヘッダーに出す（検索語は出さない）
  const t0 = performance.now();
  const supabase = await createSupabaseServer();
  const { data: claimsData } = await supabase.auth.getClaims();
  const userId = claimsData?.claims.sub;
  const tAuth = performance.now();

  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: profile } = await supabaseAdmin
    .from("profiles")
    .select("tenant_id")
    .eq("id", userId)
    .single();
  const tProfile = performance.now();

  if (!profile?.tenant_id) {
    return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
  }

  const { searchParams } = new URL(request.url);
  const q = searchParams.get("q") || "";
  const scopeParam = searchParams.get("scope") || "all";
  const scope: Scope = (VALID_SCOPES as readonly string[]).includes(scopeParam)
    ? (scopeParam as Scope)
    : "all";
  const category = searchParams.get("category") || "";
  const priority = searchParams.get("priority") || "";
  const status = searchParams.get("status") || "";
  const company = searchParams.get("company") || "";
  const from = searchParams.get("from") || "";
  const to = searchParams.get("to") || "";
  const page = Math.max(parseInt(searchParams.get("page") || "1", 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(searchParams.get("limit") || "50", 10) || 50, 1), 200);

  const { include, exclude } = parseSearchQuery(q);

  const { data, error } = await supabaseAdmin.rpc("search_mails", {
    p_tenant_id: profile.tenant_id,
    p_include: include.map(escapeLikePattern),
    p_exclude: exclude.map(escapeLikePattern),
    p_scope: scope,
    p_category: category || null,
    p_priority: priority || null,
    p_status: status || null,
    p_company: company || null,
    p_from: from || null,
    p_to: to || null,
    p_limit: limit,
    p_offset: (page - 1) * limit,
  });

  const tRpc = performance.now();

  if (error) {
    console.error("Failed to fetch mails:", error);
    return NextResponse.json({ error: "Failed to fetch mails" }, { status: 500 });
  }

  const rows = data ?? [];
  const total = rows.length > 0 ? Number(rows[0].total_count) : 0;
  // total_count はウィンドウ関数の値、本文と AI 生データは一覧で使わないので返さない
  const mails = rows.map(
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    ({ total_count, body_text, ai_raw_response, ...mail }: Record<string, unknown>) => mail
  );

  const ms = (a: number, b: number) => Math.round(b - a);
  const timing = {
    auth: ms(t0, tAuth),
    profile: ms(tAuth, tProfile),
    rpc: ms(tProfile, tRpc),
    total: ms(t0, performance.now()),
  };
  console.log(
    `[mails-timing] ${JSON.stringify({ ...timing, scope, include: include.length, exclude: exclude.length, rows: mails.length })}`
  );

  return NextResponse.json(
    { mails, total, page, limit },
    {
      headers: {
        "Server-Timing": Object.entries(timing).map(([k, v]) => `${k};dur=${v}`).join(", "),
      },
    }
  );
}
