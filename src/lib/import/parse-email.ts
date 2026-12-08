import { simpleParser, type ParsedMail } from "mailparser";
import crypto from "crypto";
import { classifyMail } from "@/lib/classify-mail";
import { extractTextFromFile } from "@/lib/attachments/extract-text";
import { isNewsletter, isExcludedSender } from "@/lib/import/newsletter-filter";
import { classifySkillsheetByRule } from "@/lib/attachments/classify-skillsheet-rule";
import { extractSharedUrls } from "@/lib/import/extract-shared-urls";
import { lookupCompanyName, type CompanyMapping } from "@/lib/import/company-match";
import type { SkillsheetResult } from "@/lib/attachments/classify-skillsheet";

export type ParsedEmailData = {
  messageId: string | null;
  subject: string;
  sender: string;
  senderName: string;
  receivedAt: string;
  bodyText: string;
  rawHeaders?: string;
  attachments: {
    fileName: string;
    contentType: string;
    content: Buffer;
  }[];
};

function extractSenderName(from: string): string {
  const match = from.match(/^"?([^"<]+)"?\s*</);
  return match ? match[1].trim() : from;
}

export async function parseEml(raw: Buffer | string): Promise<ParsedEmailData> {
  const parsed: ParsedMail = await simpleParser(raw);

  const sender = parsed.from?.text || "";
  const bodyText = parsed.text || "";

  const attachments = (parsed.attachments || []).map((att) => ({
    fileName: att.filename || "unknown",
    contentType: att.contentType || "application/octet-stream",
    content: att.content,
  }));

  // messageId がない場合はハッシュで生成
  const messageId = parsed.messageId
    || `hash-${crypto.createHash("sha256").update(`${parsed.subject || ""}|${sender}|${parsed.date?.toISOString() || ""}|${bodyText.slice(0, 200)}`).digest("hex").slice(0, 16)}`;

  // ヘッダーをテキスト化（メルマガ判定用）
  const rawHeaders = parsed.headerLines
    ?.map((h: { key: string; line: string }) => h.line)
    .join("\n") || "";

  return {
    messageId,
    subject: parsed.subject || "(件名なし)",
    sender,
    senderName: extractSenderName(sender),
    receivedAt: parsed.date?.toISOString() || new Date().toISOString(),
    bodyText,
    rawHeaders,
    attachments,
  };
}

export type ImportContext = {
  skipNewsletters: boolean;
  excludeSenders: string[];
  companyMappings: CompanyMapping[];
};

// テナント設定と会社名マッピングを取り込みバッチごとに1回だけ取得する
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadImportContext(tenantId: string, supabaseAdmin: any): Promise<ImportContext> {
  const [{ data: tenantSettings }, { data: companyMappings }] = await Promise.all([
    supabaseAdmin
      .from("tenants")
      .select("skip_newsletters, exclude_senders")
      .eq("id", tenantId)
      .single(),
    supabaseAdmin
      .from("sender_companies")
      .select("domain, company_name")
      .eq("tenant_id", tenantId),
  ]);

  return {
    skipNewsletters: !!tenantSettings?.skip_newsletters,
    excludeSenders: tenantSettings?.exclude_senders || [],
    companyMappings: companyMappings || [],
  };
}

export async function classifyAndSave(
  email: ParsedEmailData,
  tenantId: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabaseAdmin: any,
  context?: ImportContext
) {
  const ctx = context ?? (await loadImportContext(tenantId, supabaseAdmin));

  // メルマガ・除外送信者フィルター
  if (ctx.skipNewsletters) {
    if (isNewsletter({ sender: email.sender, subject: email.subject, headers: email.rawHeaders })) {
      return { skipped: true, mailId: null, reason: "newsletter" };
    }
  }

  if (ctx.excludeSenders.length > 0) {
    if (isExcludedSender(email.sender, ctx.excludeSenders)) {
      return { skipped: true, mailId: null, reason: "excluded_sender" };
    }
  }

  // 重複チェック（同一の一斉配信を複数テナントが受信し得るためテナント単位で判定）
  if (email.messageId) {
    const { data: existing } = await supabaseAdmin
      .from("mails")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("message_id", email.messageId)
      .maybeSingle();

    if (existing) return { skipped: true, mailId: existing.id };
  }

  const classification = await classifyMail(
    email.subject,
    email.bodyText,
    email.sender
  );

  // 添付のテキスト抽出とスキルシート判別を先に行い、結果をメールのタグに反映する
  const processedAttachments: {
    fileName: string;
    contentType: string;
    content: Buffer;
    fileType: string;
    extractedText: string;
    status: string;
    skillsheet: SkillsheetResult | null;
  }[] = [];

  for (const att of email.attachments) {
    const fileExt = att.fileName.split(".").pop()?.toLowerCase();
    const fileType =
      fileExt === "xlsx" || fileExt === "xls"
        ? "excel"
        : fileExt === "pdf"
          ? "pdf"
          : fileExt === "docx" || fileExt === "doc"
            ? "word"
            : "other";

    let extractedText = "";
    let attachmentStatus = "pending";
    let skillsheet: SkillsheetResult | null = null;
    try {
      const { text, isPasswordProtected } = await extractTextFromFile(att.content, att.fileName);
      if (isPasswordProtected) {
        attachmentStatus = "skipped";
      } else if (text) {
        extractedText = text.slice(0, 10000);
        attachmentStatus = "processed";
      }
    } catch (err) {
      console.error("Failed to extract text from attachment:", err);
    }

    if (attachmentStatus === "processed") {
      skillsheet = classifySkillsheetByRule(extractedText, att.fileName);
    }

    processedAttachments.push({
      fileName: att.fileName,
      contentType: att.contentType,
      content: att.content,
      fileType,
      extractedText,
      status: attachmentStatus,
      skillsheet,
    });
  }

  // 外部共有URL・会社名・追加タグ
  const sharedUrls = extractSharedUrls(email.bodyText);

  const companyName = lookupCompanyName(email.sender, ctx.companyMappings);

  const tags = [...classification.tags];
  if (sharedUrls.length > 0 && !tags.includes("外部共有リンク")) tags.push("外部共有リンク");
  if (
    processedAttachments.some((a) => a.skillsheet?.is_skillsheet) &&
    !tags.includes("スキルシート")
  ) {
    tags.push("スキルシート");
  }

  // メール保存（重複時はスキップ）
  const { data: mail, error } = await supabaseAdmin
    .from("mails")
    .upsert(
      {
        tenant_id: tenantId,
        message_id: email.messageId,
        subject: email.subject,
        sender: email.sender,
        sender_name: email.senderName,
        received_at: email.receivedAt,
        body_text: email.bodyText,
        body_summary: classification.summary,
        category: classification.category,
        priority: classification.priority,
        related_people: classification.related_people,
        action_required: classification.action_required,
        tags,
        shared_urls: sharedUrls.length > 0 ? sharedUrls : null,
        company_name: companyName,
        ai_raw_response: classification as unknown as Record<string, unknown>,
      },
      { onConflict: "tenant_id,message_id", ignoreDuplicates: true }
    )
    .select("id")
    .single();

  // upsert + ignoreDuplicates の場合、重複時は data が null になる
  if (!mail) {
    const { data: existing } = await supabaseAdmin
      .from("mails")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("message_id", email.messageId)
      .maybeSingle();

    if (existing) return { skipped: true, mailId: existing.id };
    if (error) throw new Error(`Failed to save mail: ${error?.message}`);
    return { skipped: true, mailId: null };
  }

  // 添付ファイル保存
  for (const att of processedAttachments) {
    const storagePath = `${tenantId}/${Date.now()}_${att.fileName}`;

    await supabaseAdmin.storage
      .from("attachments")
      .upload(storagePath, att.content, { contentType: att.contentType });

    await supabaseAdmin.from("attachments").insert({
      mail_id: mail.id,
      tenant_id: tenantId,
      file_name: att.fileName,
      file_type: att.fileType,
      storage_path: storagePath,
      extracted_text: att.extractedText,
      structured_data: att.skillsheet as unknown as Record<string, unknown> | null,
      person_name: att.skillsheet?.person_name ?? null,
      skills: att.skillsheet?.skills?.length ? att.skillsheet.skills : null,
      available_from: att.skillsheet?.available_from ?? null,
      status: att.status,
    });
  }

  return { skipped: false, mailId: mail.id };
}
