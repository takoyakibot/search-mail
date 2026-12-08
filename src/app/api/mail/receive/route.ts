import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/server";
import { classifyAndSave, type ParsedEmailData } from "@/lib/import/parse-email";

function stripHtml(html: string): string {
  return html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractSenderName(from: string): string {
  const match = from.match(/^"?([^"<]+)"?\s*</);
  return match ? match[1].trim() : from;
}

function resolveTenantId(to: string, domain: string): string | null {
  const match = to.match(new RegExp(`([^@\\s<]+)@${domain.replace(/\./g, "\\.")}`));
  return match ? match[1] : null;
}

export async function POST(request: NextRequest) {
  try {
    const formData = await request.formData();

    const to = (formData.get("to") as string) || "";
    const from = (formData.get("from") as string) || "";
    const subject = (formData.get("subject") as string) || "";
    const text = (formData.get("text") as string) || "";
    const html = (formData.get("html") as string) || "";
    const headers = (formData.get("headers") as string) || "";
    const messageId = headers.match(/Message-ID:\s*<?([^>\s]+)>?/i)?.[1] || null;

    // メール本文の抽出（テキスト優先、なければHTMLからテキスト変換）
    const bodyText = text || stripHtml(html);

    // テナント特定
    const inboundDomain = process.env.INBOUND_EMAIL_DOMAIN || "inbound.yourdomain.com";
    const tenantIdentifier = resolveTenantId(to, inboundDomain);

    if (!tenantIdentifier) {
      console.error("Could not resolve tenant from address:", to);
      return NextResponse.json({ error: "Unknown tenant" }, { status: 400 });
    }

    // テナント検索
    const { data: tenant } = await supabaseAdmin
      .from("tenants")
      .select("id")
      .eq("domain", tenantIdentifier)
      .single();

    if (!tenant) {
      console.error("Tenant not found:", tenantIdentifier);
      return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
    }

    // 取り込み経路（Gmail/Outlook/.eml）と同じ共通処理で分類・スキルシート判別・社名付与・保存を行う
    const attachmentCount = parseInt((formData.get("attachments") as string) || "0", 10);
    const attachments: ParsedEmailData["attachments"] = [];
    for (let i = 1; i <= attachmentCount; i++) {
      const file = formData.get(`attachment${i}`) as File | null;
      if (!file) continue;
      attachments.push({
        fileName: file.name,
        contentType: file.type || "application/octet-stream",
        content: Buffer.from(await file.arrayBuffer()),
      });
    }

    const dateHeader = headers.match(/^Date:\s*(.+)$/im)?.[1];
    const parsedDate = dateHeader ? new Date(dateHeader) : null;

    const email: ParsedEmailData = {
      messageId,
      subject: subject || "(件名なし)",
      sender: from,
      senderName: extractSenderName(from),
      receivedAt: parsedDate && !isNaN(parsedDate.getTime())
        ? parsedDate.toISOString()
        : new Date().toISOString(),
      bodyText,
      rawHeaders: headers,
      attachments,
    };

    const result = await classifyAndSave(email, tenant.id, supabaseAdmin);
    if (result.skipped) {
      return NextResponse.json({ message: "Mail skipped", reason: result.reason ?? "duplicate" }, { status: 200 });
    }

    return NextResponse.json({ message: "Mail received and classified" }, { status: 200 });
  } catch (error) {
    console.error("Webhook processing error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
