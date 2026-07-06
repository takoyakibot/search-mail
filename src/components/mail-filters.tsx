"use client";

type MailFiltersProps = {
  query: string;
  category: string;
  priority: string;
  status: string;
  scope: string;
  company: string;
  companies: string[];
  total: number | null;
  onQueryChange: (v: string) => void;
  onCategoryChange: (v: string) => void;
  onPriorityChange: (v: string) => void;
  onStatusChange: (v: string) => void;
  onScopeChange: (v: string) => void;
  onCompanyChange: (v: string) => void;
  onClear: () => void;
};

const categories = ["人材関連", "案件・プロジェクト", "アンケート・調査", "営業・受注", "その他"];
const priorities = ["高", "中", "低"];
const statuses = ["未処理", "処理中", "完了"];
const scopes = [
  { value: "all", label: "すべて（件名・本文・送信者・添付）" },
  { value: "subject", label: "件名のみ" },
  { value: "subject_body", label: "件名＋本文" },
  { value: "sender", label: "送信者" },
];

export function MailFilters({
  query,
  category,
  priority,
  status,
  scope,
  company,
  companies,
  onQueryChange,
  onCategoryChange,
  onPriorityChange,
  onStatusChange,
  onScopeChange,
  onCompanyChange,
  onClear,
  total,
}: MailFiltersProps) {
  const hasFilters = query || category || priority || status || scope !== "all" || company;
  return (
    <div className="space-y-4 rounded-lg border border-gray-200 bg-white p-4">
      <div className="space-y-1">
        <div className="flex gap-2">
          <input
            type="text"
            placeholder='キーワード検索（スペース区切りでAND、-語 で除外、"..." で句検索）'
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
          <select
            value={scope}
            onChange={(e) => onScopeChange(e.target.value)}
            className="shrink-0 rounded-md border border-gray-300 px-2 py-1.5 text-sm"
            aria-label="検索範囲"
          >
            {scopes.map((s) => (
              <option key={s.value} value={s.value}>{s.label}</option>
            ))}
          </select>
        </div>
        <p className="text-xs text-gray-400">
          例: <code>Java 大阪 -メルマガ</code> … Java と大阪を含み、メルマガを含まない
        </p>
      </div>
      <div className="flex flex-wrap items-end gap-4">
        <div>
          <label className="mb-1 block text-xs font-medium text-gray-600">カテゴリ</label>
          <select
            value={category}
            onChange={(e) => onCategoryChange(e.target.value)}
            className="rounded-md border border-gray-300 px-2 py-1.5 text-sm"
          >
            <option value="">すべて</option>
            {categories.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-gray-600">優先度</label>
          <select
            value={priority}
            onChange={(e) => onPriorityChange(e.target.value)}
            className="rounded-md border border-gray-300 px-2 py-1.5 text-sm"
          >
            <option value="">すべて</option>
            {priorities.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-gray-600">処理状況</label>
          <select
            value={status}
            onChange={(e) => onStatusChange(e.target.value)}
            className="rounded-md border border-gray-300 px-2 py-1.5 text-sm"
          >
            <option value="">すべて</option>
            {statuses.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </div>
        {companies.length > 0 && (
          <div>
            <label className="mb-1 block text-xs font-medium text-gray-600">会社</label>
            <select
              value={company}
              onChange={(e) => onCompanyChange(e.target.value)}
              className="rounded-md border border-gray-300 px-2 py-1.5 text-sm"
            >
              <option value="">すべて</option>
              {companies.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
        )}
        {hasFilters && (
          <button
            onClick={onClear}
            className="rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-50"
          >
            クリア
          </button>
        )}
        <div className="ml-auto text-sm text-gray-500">
          {total !== null && `${total}件`}
        </div>
      </div>
    </div>
  );
}
