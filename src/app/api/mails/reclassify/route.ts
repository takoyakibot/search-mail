import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/server";
import { createSupabaseServer } from "@/lib/supabase/auth-server";
import { classifyByRule } from "@/lib/classify-mail";
import { classifySkillsheetByRule } from "@/lib/attachments/classify-skillsheet-rule";
import { extractSharedUrls } from "@/lib/import/extract-shared-urls";
import { lookupCompanyName } from "@/lib/import/company-match";

// Vercel のタイムアウト内に収まるよう1リクエストの処理件数を絞り、
// クライアント側が hasMore を見てループ呼び出しする
const BATCH_SIZE = 200;
const UPDATE_CONCURRENCY = 20;

export async function POST(request: NextRequest) {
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
  const tenantId = profile.tenant_id;

  const body = await request.json().catch(() => ({}));
  const offset = Math.max(0, parseInt(String(body.offset ?? 0), 10) || 0);

  // created_at 昇順は再分類で変化しないため offset ページングが安定する
  const { data: mails, count, error } = await supabaseAdmin
    .from("mails")
    .select("id, subject, body_text, sender", { count: "exact" })
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .range(offset, offset + BATCH_SIZE - 1);

  if (error) {
    return NextResponse.json({ error: "Failed to fetch mails" }, { status: 500 });
  }

  const { data: companyMappings, error: companyError } = await supabaseAdmin
    .from("sender_companies")
    .select("domain, company_name")
    .eq("tenant_id", tenantId);

  if (companyError) {
    console.error("Failed to fetch sender_companies:", companyError);
    return NextResponse.json({ error: "Failed to fetch sender_companies" }, { status: 500 });
  }

  const mailIds = (mails || []).map((m: { id: string }) => m.id);
  const attachmentsResult = mailIds.length
    ? await supabaseAdmin
        .from("attachments")
        .select("id, mail_id, file_name, extracted_text")
        .in("mail_id", mailIds)
    : { data: [], error: null };

  if (attachmentsResult.error) {
    console.error("Failed to fetch attachments:", attachmentsResult.error);
    return NextResponse.json({ error: "Failed to fetch attachments" }, { status: 500 });
  }

  const { data: attachments } = attachmentsResult;

  type Att = { id: string; mail_id: string; file_name: string | null; extracted_text: string | null };
  const attsByMail = new Map<string, Att[]>();
  for (const att of (attachments || []) as Att[]) {
    const list = attsByMail.get(att.mail_id) || [];
    list.push(att);
    attsByMail.set(att.mail_id, list);
  }

  let processed = 0;
  let failed = 0;

  const reclassifyOne = async (mail: {
    id: string;
    subject: string | null;
    body_text: string | null;
    sender: string | null;
  }) => {
    const classification = classifyByRule(mail.subject || "", mail.body_text || "");
    const sharedUrls = extractSharedUrls(mail.body_text || "");
    const companyName = lookupCompanyName(mail.sender || "", companyMappings || []);

    let hasSkillsheet = false;
    for (const att of attsByMail.get(mail.id) || []) {
      if (!att.extracted_text) continue;
      const result = classifySkillsheetByRule(att.extracted_text, att.file_name || "unknown");
      if (result.is_skillsheet) hasSkillsheet = true;
      const { error: attError } = await supabaseAdmin
        .from("attachments")
        .update({
          structured_data: result as unknown as Record<string, unknown>,
          person_name: result.person_name,
          skills: result.skills.length ? result.skills : null,
          available_from: result.available_from,
        })
        .eq("id", att.id);
      if (attError) {
        throw new Error(`Failed to update attachments ${att.id}: ${attError.message}`);
      }
    }

    const tags = [...classification.tags];
    if (sharedUrls.length > 0 && !tags.includes("外部共有リンク")) tags.push("外部共有リンク");
    if (hasSkillsheet && !tags.includes("スキルシート")) tags.push("スキルシート");

    // status はユーザー操作の結果なので更新しない
    const { error: mailError } = await supabaseAdmin
      .from("mails")
      .update({
        category: classification.category,
        priority: classification.priority,
        action_required: classification.action_required,
        tags,
        shared_urls: sharedUrls.length > 0 ? sharedUrls : null,
        company_name: companyName,
      })
      .eq("id", mail.id);

    if (mailError) {
      throw new Error(`Failed to update mails ${mail.id}: ${mailError.message}`);
    }

    processed++;
  };

  const targets = (mails || []) as Parameters<typeof reclassifyOne>[0][];
  for (let i = 0; i < targets.length; i += UPDATE_CONCURRENCY) {
    const chunk = targets.slice(i, i + UPDATE_CONCURRENCY);
    const results = await Promise.allSettled(chunk.map(reclassifyOne));
    for (const r of results) {
      if (r.status === "rejected") {
        failed++;
        console.error("Reclassify failed:", r.reason);
      }
    }
  }

  const total = count ?? 0;
  const nextOffset = offset + BATCH_SIZE;

  return NextResponse.json({
    processed,
    failed,
    total,
    nextOffset,
    hasMore: nextOffset < total,
  });
}
