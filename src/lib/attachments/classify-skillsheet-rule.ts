import type { SkillsheetResult } from "./classify-skillsheet";
import { TECH_KEYWORDS } from "./tech-keywords";

// ファイル名ヒットは強いシグナルなので3点、本文マーカーは各1点。
// 合計3点以上でスキルシートと判定する
const FILENAME_SCORE = 3;
const SKILLSHEET_THRESHOLD = 3;

const FILENAME_PATTERNS = [
  /スキルシート/, /スキル表/, /技術経歴/, /職務経歴/, /経歴書/, /業務経歴/,
  /skill ?sheet/i, /resume/i, /(^|[^a-z])cv([^a-z]|$)/i,
];

const TEXT_MARKERS = [
  "氏名", "フリガナ", "ふりがな", "イニシャル", "年齢", "性別",
  "最寄駅", "最寄り駅", "稼働", "参画", "経験年数", "資格",
  "自己PR", "得意分野", "対応可能工程", "単価", "並行", "実務経験",
];

// マーカー・氏名・稼働時期の探索は先頭のみで十分（ヘッダ部にある）
const HEAD_LIMIT = 5000;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function extractSkills(text: string): string[] {
  const found: string[] = [];
  const lower = text.toLowerCase();
  for (const kw of TECH_KEYWORDS) {
    // 2文字以下の英数字キーワード（Go, R…）は前後が英数字でない場合のみマッチ
    if (kw.length <= 2 && /^[A-Za-z0-9#+]+$/.test(kw)) {
      const re = new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(kw)}($|[^A-Za-z0-9])`, "i");
      if (re.test(text)) found.push(kw);
    } else if (lower.includes(kw.toLowerCase())) {
      found.push(kw);
    }
  }
  return suppressSubstringMatches(found, lower);
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  for (;;) {
    const at = haystack.indexOf(needle, idx);
    if (at === -1) break;
    count++;
    idx = at + needle.length;
  }
  return count;
}

// "MySQLの経験" → ['SQL','MySQL'] のような、より長いマッチに完全に内包される
// 短いマッチを除外する。出現回数が一致する場合のみ「内包されている」とみなすため、
// "JavaとJavaScript" のように両方が独立に出現するケースは両方残る。
function suppressSubstringMatches(found: string[], lower: string): string[] {
  return found.filter((k) => {
    const kLower = k.toLowerCase();
    const kCount = countOccurrences(lower, kLower);
    const isSubsumedByLonger = found.some((l) => {
      if (l === k) return false;
      const lLower = l.toLowerCase();
      if (!lLower.includes(kLower)) return false;
      return countOccurrences(lower, lLower) === kCount;
    });
    return !isSubsumedByLonger;
  });
}

function extractPersonName(head: string): string | null {
  const m = head.match(/氏\s*名[\s:：]+([^\s\n:：（(]{1,20})/);
  return m ? m[1] : null;
}

function toIsoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

export function extractAvailableFrom(head: string, reference: Date): string | null {
  for (const line of head.split("\n")) {
    if (!/(稼働|参画|開始|入場)/.test(line)) continue;
    if (line.includes("即日")) return toIsoDate(reference);
    const ym = line.match(/(\d{4})年\s*(\d{1,2})月/);
    if (ym) return `${ym[1]}-${String(ym[2]).padStart(2, "0")}-01`;
    const monthOnly = line.match(/(\d{1,2})月/);
    if (monthOnly) {
      const month = parseInt(monthOnly[1], 10);
      if (month >= 1 && month <= 12) {
        // 年の記載がない場合、基準月以降なら今年・過ぎていれば来年と解釈
        const year =
          month >= reference.getMonth() + 1
            ? reference.getFullYear()
            : reference.getFullYear() + 1;
        return `${year}-${String(month).padStart(2, "0")}-01`;
      }
    }
  }
  return null;
}

export function classifySkillsheetByRule(
  extractedText: string,
  fileName: string,
  reference: Date = new Date()
): SkillsheetResult {
  let score = 0;
  if (FILENAME_PATTERNS.some((p) => p.test(fileName))) score += FILENAME_SCORE;

  const head = extractedText.slice(0, HEAD_LIMIT);
  for (const marker of TEXT_MARKERS) {
    if (head.includes(marker)) score += 1;
  }

  if (score < SKILLSHEET_THRESHOLD) {
    return {
      is_skillsheet: false,
      person_name: null,
      skills: [],
      available_from: null,
      summary: fileName,
    };
  }

  return {
    is_skillsheet: true,
    person_name: extractPersonName(head),
    skills: extractSkills(extractedText),
    available_from: extractAvailableFrom(head, reference),
    summary: `スキルシート: ${fileName}`,
  };
}
