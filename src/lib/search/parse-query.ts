// 検索ボックスの入力をAND語・除外語に分解する。
// 対応構文: スペース区切りAND / -語 で除外 / "..." で句
export type ParsedQuery = { include: string[]; exclude: string[] };

export function parseSearchQuery(input: string): ParsedQuery {
  const include: string[] = [];
  const exclude: string[] = [];

  // 全角スペース→半角、全角マイナス(U+2212)・全角ハイフン(U+FF0D)→半角
  const normalized = input
    .replace(/　/g, " ")
    .replace(/[−－]/g, "-");

  // (-)"句" または (-)語 にマッチ。語頭の - のみ除外記号として解釈する
  const re = /(^|\s)(-?)"([^"]*)"|(^|\s)(-?)([^\s"]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(normalized)) !== null) {
    const negative = (m[2] || m[5]) === "-";
    const term = (m[3] ?? m[6] ?? "").trim();
    // 空文字と記号だけのトークン（単独の - 等）は無視する
    if (!term || /^-+$/.test(term)) continue;
    (negative ? exclude : include).push(term);
  }
  return { include, exclude };
}

// ILIKE パターン用エスケープ（デフォルトのエスケープ文字 \ を使用）
export function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}
