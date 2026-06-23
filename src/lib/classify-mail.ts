export type ClassifyResult = {
  category: string;
  priority: string;
  summary: string;
  related_people: string[];
  action_required: boolean;
  tags: string[];
};

// ========================================
// ルールベース分類（ローカル完結・コストゼロ・外部送信なし）
// ========================================
//
// メールの内容（件名・本文）には社内情報や個人情報が含まれうるため、
// 外部AIには送らず、すべてローカルのキーワード判定で分類する。
//
// カテゴリは「どのキーワードが何件ヒットしたか」で判定する。
// 「要員紹介：…JAVA案件経験あり」「案件紹介：…要員募集」のように
// 複数カテゴリの語が混在する場合は、ヒット数の多いカテゴリを採用し、
// 同数のときは categoryRules の並び順（先勝ち）で決める。

const categoryRules: { keywords: string[]; category: string }[] = [
  { keywords: ["スキルシート", "経歴書", "要員", "技術者", "エンジニア", "人材", "アサイン", "稼働", "参画"], category: "人材関連" },
  { keywords: ["案件", "プロジェクト", "PJ", "開発", "構築", "運用", "保守", "要件定義"], category: "案件・プロジェクト" },
  { keywords: ["アンケート", "調査", "回答", "ヒアリング", "フィードバック"], category: "アンケート・調査" },
  { keywords: ["見積", "契約", "受注", "発注", "請求", "納品", "商談", "提案"], category: "営業・受注" },
];

const urgencyKeywords = ["至急", "緊急", "急ぎ", "ASAP", "本日中", "今日中", "明日まで"];
const actionKeywords = ["ご確認ください", "ご対応", "ご返信", "お願い", "依頼", "要回答"];

function classifyByRule(subject: string, body: string): ClassifyResult {
  const originalText = `${subject} ${body}`;
  const text = originalText.toLowerCase();

  // カテゴリ判定: 各カテゴリのキーワードヒット数を数え、最多のカテゴリを採用。
  // 同数なら配列の先頭（優先度の高い）カテゴリが勝つ（strict > のため）。
  let category = "その他";
  let bestCount = 0;
  for (const rule of categoryRules) {
    const count = rule.keywords.filter((kw) => originalText.includes(kw)).length;
    if (count > bestCount) {
      bestCount = count;
      category = rule.category;
    }
  }

  // 優先度判定
  let priority = "低";
  if (urgencyKeywords.some((kw) => originalText.includes(kw))) {
    priority = "高";
  } else if (actionKeywords.some((kw) => originalText.includes(kw))) {
    priority = "中";
  }

  // 要対応判定
  const actionRequired = actionKeywords.some((kw) => originalText.includes(kw));

  // 簡易要約（件名をそのまま使う）
  const summary = subject.slice(0, 50) || "(件名なし)";

  // 簡易タグ
  const tags: string[] = [];
  if (text.includes("スキルシート") || text.includes("経歴書")) tags.push("スキルシート");
  if (text.includes("見積")) tags.push("見積");
  if (text.includes("契約")) tags.push("契約");
  if (urgencyKeywords.some((kw) => originalText.includes(kw))) tags.push("急ぎ");

  return {
    category,
    priority,
    summary,
    related_people: [],
    action_required: actionRequired,
    tags,
  };
}

// ========================================
// エントリポイント
// ========================================
//
// 呼び出し側の互換性のため async シグネチャは維持する（内部処理は同期）。

export async function classifyMail(
  subject: string,
  body: string
): Promise<ClassifyResult> {
  return classifyByRule(subject, body);
}
