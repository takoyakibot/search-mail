export type CompanyMapping = { domain: string; company_name: string };

function extractDomain(senderEmail: string): string | null {
  const m = senderEmail.toLowerCase().match(/@([a-z0-9][a-z0-9.-]*[a-z0-9])/);
  return m ? m[1] : null;
}

// サブドメインは親ドメイン定義にマッチさせる（複数マッチ時は最長ドメイン優先）
export function lookupCompanyName(
  senderEmail: string,
  mappings: CompanyMapping[]
): string | null {
  const domain = extractDomain(senderEmail);
  if (!domain) return null;

  let best: { domain: string; name: string } | null = null;
  for (const mapping of mappings) {
    const d = mapping.domain.toLowerCase().trim().replace(/^@/, "");
    if (!d) continue;
    if (domain === d || domain.endsWith("." + d)) {
      if (!best || d.length > best.domain.length) {
        best = { domain: d, name: mapping.company_name };
      }
    }
  }
  return best?.name ?? null;
}
