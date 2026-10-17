"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Header } from "@/components/header";

type TenantInfo = {
  tenantId: string;
  tenantName: string;
  domain: string;
  plan: string;
  emailLimit: number;
  inboundAddress: string;
  skipNewsletters: boolean;
  excludeSenders: string[];
};

type Company = { id: string; domain: string; company_name: string };

export default function SettingsPage() {
  const router = useRouter();
  const [info, setInfo] = useState<TenantInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [skipNewsletters, setSkipNewsletters] = useState(true);
  const [excludeSenders, setExcludeSenders] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState("");
  const [companies, setCompanies] = useState<Company[]>([]);
  const [newDomain, setNewDomain] = useState("");
  const [newCompanyName, setNewCompanyName] = useState("");
  const [companyError, setCompanyError] = useState("");
  const [reclassifying, setReclassifying] = useState(false);
  const [reclassifyProgress, setReclassifyProgress] = useState("");

  useEffect(() => {
    fetch("/api/settings/tenant")
      .then((res) => {
        if (res.status === 401) {
          router.push("/login");
          return null;
        }
        return res.json();
      })
      .then((data) => {
        if (data) {
          setInfo(data);
          setSkipNewsletters(data.skipNewsletters ?? true);
          setExcludeSenders((data.excludeSenders || []).join("\n"));
        }
      })
      .catch(console.error)
      .finally(() => setLoading(false));

    fetch("/api/settings/companies")
      .then((res) => (res.ok ? res.json() : { companies: [] }))
      .then((data) => setCompanies(data.companies || []))
      .catch(console.error);
  }, [router]);

  const handleSaveFilters = async () => {
    setSaving(true);
    setSaveMessage("");

    const senders = excludeSenders
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      const res = await fetch("/api/settings/tenant", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ skipNewsletters, excludeSenders: senders }),
      });

      if (res.ok) {
        setSaveMessage("保存しました");
        setTimeout(() => setSaveMessage(""), 3000);
      } else {
        setSaveMessage("保存に失敗しました");
      }
    } catch {
      setSaveMessage("保存に失敗しました");
    } finally {
      setSaving(false);
    }
  };

  const handleAddCompany = async () => {
    setCompanyError("");
    const res = await fetch("/api/settings/companies", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ domain: newDomain, companyName: newCompanyName }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setCompanyError(data.error || "追加に失敗しました");
      return;
    }
    const { company } = await res.json();
    setCompanies((prev) => [
      ...prev.filter((c) => c.id !== company.id),
      company,
    ].sort((a, b) => a.company_name.localeCompare(b.company_name, "ja")));
    setNewDomain("");
    setNewCompanyName("");
  };

  const handleDeleteCompany = async (id: string) => {
    setCompanyError("");
    const res = await fetch(`/api/settings/companies?id=${id}`, { method: "DELETE" });
    if (res.ok) {
      setCompanies((prev) => prev.filter((c) => c.id !== id));
    } else {
      setCompanyError("削除に失敗しました");
    }
  };

  const handleReclassify = async () => {
    if (!confirm("既存メール全件に分類ルール・会社名マッピングを再適用します。よろしいですか？")) return;
    setReclassifying(true);
    setReclassifyProgress("");
    let offset = 0;
    let done = 0;
    let failed = 0;
    try {
      while (true) {
        const res = await fetch("/api/mails/reclassify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ offset }),
        });
        if (!res.ok) {
          setReclassifyProgress("再適用に失敗しました");
          return;
        }
        const data = await res.json();
        done += data.processed;
        failed += data.failed ?? 0;
        setReclassifyProgress(
          `${done} / ${data.total} 件処理済み${failed > 0 ? `（失敗 ${failed}件）` : ""}`
        );
        if (!data.hasMore) break;
        offset = data.nextOffset;
      }
      setReclassifyProgress(
        failed > 0
          ? `完了（${done}件）・失敗 ${failed}件。時間をおいて再実行してください`
          : `完了（${done}件）`
      );
    } catch {
      setReclassifyProgress("再適用に失敗しました");
    } finally {
      setReclassifying(false);
    }
  };

  if (loading) {
    return <div className="flex min-h-screen items-center justify-center text-gray-500">読み込み中...</div>;
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <Header />

      <main className="mx-auto max-w-3xl space-y-6 px-4 py-6">
        <h2 className="text-lg font-semibold text-gray-900">テナント設定</h2>

        {info && (
          <>
            <div className="rounded-lg border border-gray-200 bg-white p-6 space-y-4">
              <div>
                <p className="text-xs font-medium text-gray-500">会社名</p>
                <p className="text-sm text-gray-900">{info.tenantName}</p>
              </div>
              <div>
                <p className="text-xs font-medium text-gray-500">プラン</p>
                <p className="text-sm text-gray-900">{info.plan}</p>
              </div>
              <div>
                <p className="text-xs font-medium text-gray-500">月間メール上限</p>
                <p className="text-sm text-gray-900">{info.emailLimit} 件</p>
              </div>
            </div>

            {/* メールフィルター設定 */}
            <div className="rounded-lg border border-gray-200 bg-white p-6 space-y-4">
              <h3 className="font-semibold text-gray-900">インポートフィルター</h3>

              <div className="flex items-center gap-3">
                <input
                  type="checkbox"
                  id="skipNewsletters"
                  checked={skipNewsletters}
                  onChange={(e) => setSkipNewsletters(e.target.checked)}
                  className="h-4 w-4 rounded border-gray-300"
                />
                <label htmlFor="skipNewsletters" className="text-sm text-gray-700">
                  メルマガ・自動配信メールを自動的にスキップする
                </label>
              </div>
              <p className="text-xs text-gray-500 ml-7">
                List-Unsubscribe ヘッダー、noreply@ 等の送信者パターン、件名パターンで判定します
              </p>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  除外する送信者（1行に1つ）
                </label>
                <textarea
                  value={excludeSenders}
                  onChange={(e) => setExcludeSenders(e.target.value)}
                  rows={5}
                  placeholder={"@example.com\nnoreply@company.co.jp\nmarketing@"}
                  className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
                <p className="mt-1 text-xs text-gray-500">
                  メールアドレスの全体または一部、@ドメイン形式で指定できます
                </p>
              </div>

              <div className="flex items-center gap-3">
                <button
                  onClick={handleSaveFilters}
                  disabled={saving}
                  className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {saving ? "保存中..." : "保存"}
                </button>
                {saveMessage && (
                  <span className={`text-sm ${saveMessage.includes("失敗") ? "text-red-600" : "text-green-600"}`}>
                    {saveMessage}
                  </span>
                )}
              </div>
            </div>

            {/* 会社名マッピング */}
            <div className="rounded-lg border border-gray-200 bg-white p-6 space-y-4">
              <h3 className="font-semibold text-gray-900">会社名マッピング</h3>
              <p className="text-xs text-gray-500">
                送信者ドメインに対応する会社名を登録すると、取り込み時に自動でメールに会社名が付きます
              </p>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={newDomain}
                  onChange={(e) => setNewDomain(e.target.value)}
                  placeholder="example.co.jp"
                  className="w-1/2 rounded-md border border-gray-300 px-3 py-2 text-sm"
                />
                <input
                  type="text"
                  value={newCompanyName}
                  onChange={(e) => setNewCompanyName(e.target.value)}
                  placeholder="株式会社Example"
                  className="w-1/2 rounded-md border border-gray-300 px-3 py-2 text-sm"
                />
                <button
                  onClick={handleAddCompany}
                  disabled={!newDomain.trim() || !newCompanyName.trim()}
                  className="shrink-0 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  追加
                </button>
              </div>
              {companyError && <p className="text-sm text-red-600">{companyError}</p>}

              {companies.length > 0 && (
                <ul className="divide-y divide-gray-100 border border-gray-100 rounded-md">
                  {companies.map((c) => (
                    <li key={c.id} className="flex items-center justify-between px-3 py-2 text-sm">
                      <span>
                        <span className="font-medium text-gray-900">{c.company_name}</span>
                        <span className="ml-2 text-gray-500">{c.domain}</span>
                      </span>
                      <button
                        onClick={() => handleDeleteCompany(c.id)}
                        className="text-xs text-red-600 hover:underline"
                      >
                        削除
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* ルール再適用 */}
            <div className="rounded-lg border border-gray-200 bg-white p-6 space-y-3">
              <h3 className="font-semibold text-gray-900">分類ルールの再適用</h3>
              <p className="text-xs text-gray-500">
                カテゴリ・タグ・共有リンク・会社名を最新のルールで再計算します（処理状況は変更されません）
              </p>
              <div className="flex items-center gap-3">
                <button
                  onClick={handleReclassify}
                  disabled={reclassifying}
                  className="rounded-md border border-gray-300 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                  {reclassifying ? "再適用中..." : "全メールに再適用"}
                </button>
                {reclassifyProgress && (
                  <span className="text-sm text-gray-600">{reclassifyProgress}</span>
                )}
              </div>
            </div>

            <div className="rounded-lg border border-blue-200 bg-blue-50 p-6 space-y-4">
              <h3 className="font-semibold text-blue-900">メール転送設定</h3>
              <div>
                <p className="text-xs font-medium text-blue-700">転送先アドレス</p>
                <code className="mt-1 block rounded bg-white px-3 py-2 text-sm font-mono text-blue-900 border border-blue-200">
                  {info.inboundAddress}
                </code>
              </div>
              <div className="space-y-3 text-sm text-blue-800">
                <h4 className="font-medium">設定手順</h4>

                <div>
                  <p className="font-medium">Gmail の場合：</p>
                  <ol className="ml-4 list-decimal space-y-1 text-blue-700">
                    <li>Gmail の「設定」→「メール転送と POP/IMAP」を開く</li>
                    <li>「転送先アドレスを追加」をクリック</li>
                    <li>上記の転送先アドレスを入力</li>
                    <li>確認メールのリンクをクリックして転送を有効化</li>
                  </ol>
                </div>

                <div>
                  <p className="font-medium">Exchange / Outlook の場合：</p>
                  <ol className="ml-4 list-decimal space-y-1 text-blue-700">
                    <li>Exchange 管理センター → メールフロー → ルールを開く</li>
                    <li>「新しいルール」→「受信メールを転送」を選択</li>
                    <li>上記の転送先アドレスを設定</li>
                    <li>ルールを保存して有効化</li>
                  </ol>
                </div>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
