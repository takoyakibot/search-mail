"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Header } from "@/components/header";
import { MailFilters } from "@/components/mail-filters";
import { MailList } from "@/components/mail-list";
import { Pagination } from "@/components/pagination";
import type { Database } from "@/types/database";

type Mail = Database["public"]["Tables"]["mails"]["Row"];

export default function DashboardPage() {
  const router = useRouter();
  const [mails, setMails] = useState<Mail[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const limit = 50;

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [priority, setPriority] = useState("");
  const [status, setStatus] = useState("");
  const [scope, setScope] = useState("all");
  const [company, setCompany] = useState("");
  const [companies, setCompanies] = useState<string[]>([]);
  const [filtersLoaded, setFiltersLoaded] = useState(false);
  const [debouncedQuery, setDebouncedQuery] = useState("");

  // localStorage から復元（検索語は待たずに確定させ、初回に空条件で検索しないようにする）
  useEffect(() => {
    const savedQuery = localStorage.getItem("mail_q") || "";
    setQuery(savedQuery);
    setDebouncedQuery(savedQuery);
    setCategory(localStorage.getItem("mail_cat") || "");
    setPriority(localStorage.getItem("mail_pri") || "");
    setStatus(localStorage.getItem("mail_st") || "");
    setScope(localStorage.getItem("mail_scope") || "all");
    setCompany(localStorage.getItem("mail_co") || "");
    setFiltersLoaded(true);
  }, []);

  // 会社一覧の取得（マウント時1回）
  useEffect(() => {
    fetch("/api/settings/companies")
      .then((res) => (res.ok ? res.json() : { companies: [] }))
      .then((data) =>
        setCompanies(
          [...new Set((data.companies || []).map((c: { company_name: string }) => c.company_name))] as string[]
        )
      )
      .catch(console.error);
  }, []);

  // localStorage に保存
  useEffect(() => {
    if (!filtersLoaded) return;
    localStorage.setItem("mail_q", query);
    localStorage.setItem("mail_cat", category);
    localStorage.setItem("mail_pri", priority);
    localStorage.setItem("mail_st", status);
    localStorage.setItem("mail_scope", scope);
    localStorage.setItem("mail_co", company);
  }, [filtersLoaded, query, category, priority, status, scope, company]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), 300);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (!filtersLoaded) return;
    setPage(1);
  }, [debouncedQuery, category, priority, status, scope, company, filtersLoaded]);

  // 条件を変えたら前の検索は打ち切る（古い結果が後から届いて上書きしないように）
  const inFlight = useRef<AbortController | null>(null);

  const fetchMails = useCallback(async () => {
    if (!filtersLoaded) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setLoading(true);
    const params = new URLSearchParams({
      page: String(page),
      limit: String(limit),
    });
    if (debouncedQuery) params.set("q", debouncedQuery);
    if (category) params.set("category", category);
    if (priority) params.set("priority", priority);
    if (status) params.set("status", status);
    if (scope !== "all") params.set("scope", scope);
    if (company) params.set("company", company);

    try {
      const res = await fetch(`/api/mails?${params}`, { signal: controller.signal });
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      const data = await res.json();
      setMails(data.mails || []);
      setTotal(data.total || 0);
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error("Failed to fetch mails:", error);
    } finally {
      if (inFlight.current === controller) setLoading(false);
    }
  }, [page, debouncedQuery, category, priority, status, scope, company, router, filtersLoaded]);

  useEffect(() => {
    fetchMails();
  }, [fetchMails]);

  const handleStatusChange = async (id: string, newStatus: string) => {
    try {
      await fetch(`/api/mails/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });
      setMails((prev) =>
        prev.map((m) => (m.id === id ? { ...m, status: newStatus } : m))
      );
    } catch (error) {
      console.error("Failed to update status:", error);
    }
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <Header onNewMails={fetchMails} />

      <main className="mx-auto max-w-7xl space-y-4 px-4 py-6">
        <MailFilters
          query={query}
          category={category}
          priority={priority}
          status={status}
          scope={scope}
          company={company}
          companies={companies}
          total={loading ? null : total}
          onQueryChange={setQuery}
          onCategoryChange={setCategory}
          onPriorityChange={setPriority}
          onStatusChange={setStatus}
          onScopeChange={setScope}
          onCompanyChange={setCompany}
          onClear={() => { setQuery(""); setCategory(""); setPriority(""); setStatus(""); setScope("all"); setCompany(""); }}
        />

        {loading && mails.length === 0 ? (
          <div className="py-12 text-center text-gray-500">読み込み中...</div>
        ) : (
          // 検索中も前の結果を出したままにし、薄く表示して更新中であることを示す
          <div className={loading ? "opacity-60 transition-opacity" : undefined} aria-busy={loading}>
            <MailList mails={mails} onStatusChange={handleStatusChange} />
            <Pagination page={page} total={total} limit={limit} onPageChange={setPage} />
          </div>
        )}
      </main>
    </div>
  );
}
