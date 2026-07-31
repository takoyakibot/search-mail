// スキルシート等が外部ストレージ共有で届くケースを検出するための
// 共有サービスドメインのホワイトリスト（ホスト名の末尾一致で判定）
const SHARED_URL_HOST_PATTERNS: RegExp[] = [
  /(^|\.)docs\.google\.com$/,
  /(^|\.)drive\.google\.com$/,
  /(^|\.)1drv\.ms$/,
  /(^|\.)onedrive\.live\.com$/,
  /\.sharepoint\.com$/,
  /(^|\.)box\.com$/,
  /(^|\.)dropbox\.com$/,
  /(^|\.)gigafile\.nu$/,
  /(^|\.)firestorage\.jp$/,
  /(^|\.)tenpu\.me$/,
];

const MAX_URLS = 20;

export function extractSharedUrls(bodyText: string): string[] {
  const candidates = bodyText.match(/https?:\/\/[^\s<>"'）」】]+/g) || [];
  const result: string[] = [];

  for (const raw of candidates) {
    const cleaned = raw.replace(/[.,;、。)]+$/, "");
    let host: string;
    try {
      host = new URL(cleaned).hostname.toLowerCase();
    } catch {
      continue;
    }
    if (!SHARED_URL_HOST_PATTERNS.some((p) => p.test(host))) continue;
    if (!result.includes(cleaned)) result.push(cleaned);
    if (result.length >= MAX_URLS) break;
  }
  return result;
}
