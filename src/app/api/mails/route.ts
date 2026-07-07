import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/server";
import { createSupabaseServer } from "@/lib/supabase/auth-server";
import { parseSearchQuery, escapeLikePattern } from "@/lib/search/parse-query";

const VALID_SCOPES = ["all", "subject", "subject_body", "sender"] as const;
type Scope = (typeof VALID_SCOPES)[number];

export async function GET(request: NextRequest) {
  const supabase = await createSupabaseServer();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: profile } = await supabaseAdmin
    .from("profiles")
    .select("tenant_id")
    .eq("id", user.id)
    .single();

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

  if (error) {
    console.error("Failed to fetch mails:", error);
    return NextResponse.json({ error: "Failed to fetch mails" }, { status: 500 });
  }

  const rows = data ?? [];
  const total = rows.length > 0 ? Number(rows[0].total_count) : 0;
  // total_count はウィンドウ関数の値なのでレスポンスからは除外する
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const mails = rows.map(({ total_count, ...mail }: Record<string, unknown>) => mail);

  return NextResponse.json({ mails, total, page, limit });
}
