import { extractTechTerms } from "./tech-terms";

export type SkillsheetResult = {
  is_skillsheet: boolean;
  person_name: string | null;
  skills: string[];
  available_from: string | null;
  summary: string;
};

// ========================================
// ローカル抽出（外部送信なし・コストゼロ）
// ========================================
//
// 以前はClaude APIに抽出テキスト（氏名・経歴などの個人情報）を送っていたが、
// コンプライアンス上の懸念とコスト（件数大）から、ローカルの機械抽出に置き換えた。
// 重要なのは技術用語なので skills を主軸に、氏名・参画可能日は正規表現でベストエフォート抽出する。

const SKILLSHEET_HINTS = /スキルシート|経歴書|職務経歴|技術経歴|skill\s*sheet/i;

// 氏名ラベルの直後にある名前らしき文字列を拾う（取れなければ null）
function extractPersonName(text: string): string | null {
  const labelMatch = text.match(
    /(?:氏\s*名|お?名前|ふりがな|フリガナ)\s*[:：]?\s*([^\s\n\r、,。:：]{2,20})/
  );
  if (labelMatch) {
    const name = labelMatch[1].trim();
    if (name) return name;
  }
  return null;
}

// 「参画可能」「稼働」「入場」などの近くにある日付を ISO 8601 (YYYY-MM-DD) で返す。
// 見つからなければテキスト内の最初の日付。どちらも無ければ null。
function extractAvailableFrom(text: string): string | null {
  const toIso = (y: string, m: string, d?: string): string => {
    const yy = y.padStart(4, "0");
    const mm = m.padStart(2, "0");
    const dd = (d ?? "1").padStart(2, "0");
    return `${yy}-${mm}-${dd}`;
  };

  // 「参画可能日: 2024/4/1」「稼働開始 2024年4月」のように、キーワード近傍の日付を優先
  const keywordDate = text.match(
    /(?:参画|稼働|入場|開始|可能)[^0-9]{0,12}(\d{4})[\/\-年.](\d{1,2})(?:[\/\-月.](\d{1,2}))?/
  );
  if (keywordDate) {
    return toIso(keywordDate[1], keywordDate[2], keywordDate[3]);
  }

  // フォールバック: テキスト内の最初の日付
  const anyDate = text.match(/(\d{4})[\/\-年.](\d{1,2})(?:[\/\-月.](\d{1,2}))?/);
  if (anyDate) {
    return toIso(anyDate[1], anyDate[2], anyDate[3]);
  }

  return null;
}

export async function classifySkillsheet(
  extractedText: string,
  fileName: string
): Promise<SkillsheetResult> {
  try {
    const skills = extractTechTerms(extractedText);

    // スキルシート判定: 技術用語が3つ以上 or ファイル名・冒頭にヒント語がある
    const head = `${fileName} ${extractedText.slice(0, 500)}`;
    const isSkillsheet = skills.length >= 3 || SKILLSHEET_HINTS.test(head);

    const personName = extractPersonName(extractedText);
    const availableFrom = extractAvailableFrom(extractedText);

    const summary = isSkillsheet
      ? `スキルシート（${personName ?? "氏名不明"}）/ スキル${skills.length}件`
      : "スキルシート以外のファイル";

    return {
      is_skillsheet: isSkillsheet,
      person_name: isSkillsheet ? personName : null,
      skills,
      available_from: isSkillsheet ? availableFrom : null,
      summary,
    };
  } catch (error) {
    console.error("Skillsheet extraction failed:", error);
    return {
      is_skillsheet: false,
      person_name: null,
      skills: [],
      available_from: null,
      summary: "解析に失敗しました",
    };
  }
}
