# 検索強化・ルールベース分類 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** マイナス検索・AND検索・検索範囲指定を備えた pg_trgm ベースの高速検索と、AI を使わないルールベース分類（案件/要員・スキルシート・外部URL・ドメイン→社名）を実装する。

**Architecture:** 検索は Postgres 関数 `search_mails()`（動的SQL + pg_trgm GIN インデックス）に集約し、API はクエリパーサの結果を RPC に渡すだけにする。分類・判別・URL抽出・社名照合はすべて純関数として `src/lib` に置き、取り込みパイプライン（`classifyAndSave`）と再分類バックフィル API の両方から呼ぶ。

**Tech Stack:** Next.js 16 (App Router) / Supabase (Postgres + pg_trgm) / TypeScript / Vitest（新規導入）

**Spec:** `docs/superpowers/specs/2026-07-06-search-and-rule-based-classification-design.md`

## Global Constraints

- この Next.js はトレーニングデータと異なる可能性がある。コードを書く前に `node_modules/next/dist/docs/` の該当ガイドを確認すること（AGENTS.md）
- UI 文言・コミットメッセージは日本語
- AI 分類コード（`classifyByAI`, `classify-skillsheet.ts`）は**削除禁止**。`CLASSIFY_MODE=ai` のときだけ動くよう残置し、デフォルトは `rule`
- `mails.status`（未処理/処理中/完了）はユーザー操作の結果。再分類で**上書き禁止**
- DB アクセスは既存 API と同じく `supabaseAdmin`（service_role）+ 認証済みプロフィールから取得した `tenant_id` の明示指定を踏襲
- 検索は ILIKE 部分一致のみ。あいまい一致（正規化・類義語）は導入しない
- ILIKE メタ文字 `%` `_` `\` は TS 側でエスケープしてから RPC に渡す
- コミットは develop 直接不可。作業ブランチ `feature/search-and-rule-classification` 上で行う

---

### Task 1: Vitest 導入 + 検索クエリパーサ

**Files:**
- Modify: `package.json`（devDependencies, scripts）
- Create: `vitest.config.ts`
- Create: `src/lib/search/parse-query.ts`
- Test: `src/lib/search/parse-query.test.ts`

**Interfaces:**
- Produces: `parseSearchQuery(input: string): { include: string[]; exclude: string[] }`
- Produces: `escapeLikePattern(term: string): string` — ILIKE 用に `\` `%` `_` を `\` でエスケープ

- [ ] **Step 1: Vitest を導入**

```bash
npm install -D vitest
```

`package.json` の scripts に追加:

```json
"test": "vitest run"
```

`vitest.config.ts` を作成:

```ts
import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  test: { environment: "node" },
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
});
```

- [ ] **Step 2: 失敗するテストを書く**

`src/lib/search/parse-query.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { parseSearchQuery, escapeLikePattern } from "./parse-query";

describe("parseSearchQuery", () => {
  it("スペース区切りをAND条件として分解する", () => {
    expect(parseSearchQuery("Java 大阪")).toEqual({
      include: ["Java", "大阪"],
      exclude: [],
    });
  });

  it("全角スペースも区切りとして扱う", () => {
    expect(parseSearchQuery("Java　大阪")).toEqual({
      include: ["Java", "大阪"],
      exclude: [],
    });
  });

  it("-プレフィックスをマイナス検索として扱う", () => {
    expect(parseSearchQuery("Java -メルマガ")).toEqual({
      include: ["Java"],
      exclude: ["メルマガ"],
    });
  });

  it("全角マイナス・全角ハイフンも除外記号として扱う", () => {
    expect(parseSearchQuery("Java −メルマガ －広告")).toEqual({
      include: ["Java"],
      exclude: ["メルマガ", "広告"],
    });
  });

  it("引用句をスペースを含む1語として扱う", () => {
    expect(parseSearchQuery('"上流 工程" Java')).toEqual({
      include: ["上流 工程", "Java"],
      exclude: [],
    });
  });

  it("引用句のマイナス検索を扱う", () => {
    expect(parseSearchQuery('-"配信 停止"')).toEqual({
      include: [],
      exclude: ["配信 停止"],
    });
  });

  it("単独の - や空文字は無視する", () => {
    expect(parseSearchQuery('- "" ')).toEqual({ include: [], exclude: [] });
  });

  it("語中のハイフンは除外記号として扱わない", () => {
    expect(parseSearchQuery("SUB-123")).toEqual({
      include: ["SUB-123"],
      exclude: [],
    });
  });

  it("空文字列は空の結果を返す", () => {
    expect(parseSearchQuery("")).toEqual({ include: [], exclude: [] });
  });
});

describe("escapeLikePattern", () => {
  it("% _ \\ をエスケープする", () => {
    expect(escapeLikePattern("100%_a\\b")).toBe("100\\%\\_a\\\\b");
  });

  it("通常の語はそのまま返す", () => {
    expect(escapeLikePattern("Java")).toBe("Java");
  });
});
```

- [ ] **Step 3: テストが失敗することを確認**

Run: `npx vitest run src/lib/search/parse-query.test.ts`
Expected: FAIL（`parse-query` モジュールが存在しない）

- [ ] **Step 4: 実装を書く**

`src/lib/search/parse-query.ts`:

```ts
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
```

注意: 正規表現の `(^|\s)` により「語頭の `-`」だけを除外記号にし、`SUB-123` のような語中ハイフンを守る。

- [ ] **Step 5: テストが通ることを確認**

Run: `npx vitest run src/lib/search/parse-query.test.ts`
Expected: PASS（全ケース）

- [ ] **Step 6: コミット**

```bash
git add package.json package-lock.json vitest.config.ts src/lib/search/
git commit -m "feat: 検索クエリパーサを追加（AND・マイナス・引用句）+ Vitest導入"
```

---

### Task 2: マイグレーション 00005 + 型定義更新

**Files:**
- Create: `supabase/migrations/00005_search_and_classification.sql`
- Modify: `src/types/database.ts`

**Interfaces:**
- Produces: RPC `search_mails(p_tenant_id, p_include, p_exclude, p_scope, p_category, p_priority, p_status, p_company, p_from, p_to, p_limit, p_offset)` → mails 全カラム + `total_count bigint`
- Produces: `mails.shared_urls text[]`, `mails.company_name text`, テーブル `sender_companies(id, tenant_id, domain, company_name, created_at)`

- [ ] **Step 1: マイグレーション SQL を書く**

`supabase/migrations/00005_search_and_classification.sql`:

```sql
-- 検索強化（pg_trgm + search_mails RPC）とルールベース分類のためのスキーマ変更

-- 1. pg_trgm 拡張とトライグラムインデックス（ILIKE '%kw%' の高速化）
create extension if not exists pg_trgm;

create index if not exists idx_mails_subject_trgm on mails using gin (subject gin_trgm_ops);
create index if not exists idx_mails_body_trgm on mails using gin (body_text gin_trgm_ops);
create index if not exists idx_mails_sender_trgm on mails using gin (sender gin_trgm_ops);
create index if not exists idx_mails_sender_name_trgm on mails using gin (sender_name gin_trgm_ops);
create index if not exists idx_attachments_text_trgm on attachments using gin (extracted_text gin_trgm_ops);

-- 2. mails への追加カラム
alter table mails add column if not exists shared_urls text[];
alter table mails add column if not exists company_name text;
create index if not exists idx_mails_company on mails(company_name);

-- 3. ドメイン→社名マッピング（テナント管理）
create table if not exists sender_companies (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid references tenants(id) not null,
  domain text not null,
  company_name text not null,
  created_at timestamptz default now(),
  unique (tenant_id, domain)
);

alter table sender_companies enable row level security;

create policy "テナントごとにデータ分離" on sender_companies
  for all
  using (tenant_id = (select tenant_id from profiles where id = auth.uid()))
  with check (tenant_id = (select tenant_id from profiles where id = auth.uid()));

-- 4. 検索条件式を組み立てるヘルパー（キーワード1語分のSQL断片を返す）
--    %L で埋め込むためトライグラムインデックスが効く定数パターンになる
create or replace function _search_match_sql(p_kw text, p_scope text)
returns text
language sql
immutable
as $$
  select '(' || concat_ws(' or ',
    case when p_scope in ('all', 'subject', 'subject_body')
      then format('coalesce(m.subject, '''') ilike %L', '%' || p_kw || '%') end,
    case when p_scope in ('all', 'subject_body')
      then format('coalesce(m.body_text, '''') ilike %L', '%' || p_kw || '%') end,
    case when p_scope in ('all', 'sender')
      then format('(coalesce(m.sender, '''') ilike %L or coalesce(m.sender_name, '''') ilike %L)',
                  '%' || p_kw || '%', '%' || p_kw || '%') end,
    case when p_scope = 'all'
      then format('exists (select 1 from attachments a where a.mail_id = m.id and a.extracted_text ilike %L)',
                  '%' || p_kw || '%') end
  ) || ')'
$$;

-- 5. 検索本体。include は AND、exclude は AND NOT。
--    NULL カラムは coalesce で空文字扱いにするため、マイナス検索で
--    NULL 行が誤って落ちる問題（NOT ILIKE の三値論理）を回避できる
create or replace function search_mails(
  p_tenant_id uuid,
  p_include text[] default '{}',
  p_exclude text[] default '{}',
  p_scope text default 'all',
  p_category text default null,
  p_priority text default null,
  p_status text default null,
  p_company text default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_limit int default 50,
  p_offset int default 0
)
returns table (
  id uuid,
  tenant_id uuid,
  message_id text,
  subject text,
  sender text,
  sender_name text,
  received_at timestamptz,
  body_text text,
  body_summary text,
  category text,
  priority text,
  related_people text[],
  action_required boolean,
  status text,
  tags text[],
  ai_raw_response jsonb,
  created_at timestamptz,
  shared_urls text[],
  company_name text,
  total_count bigint
)
language plpgsql
stable
as $$
declare
  v_sql text;
  kw text;
begin
  if p_scope not in ('all', 'subject', 'subject_body', 'sender') then
    raise exception 'invalid scope: %', p_scope;
  end if;

  v_sql := 'select m.id, m.tenant_id, m.message_id, m.subject, m.sender, m.sender_name,'
        || ' m.received_at, m.body_text, m.body_summary, m.category, m.priority,'
        || ' m.related_people, m.action_required, m.status, m.tags, m.ai_raw_response,'
        || ' m.created_at, m.shared_urls, m.company_name,'
        || ' count(*) over() as total_count'
        || ' from mails m where m.tenant_id = $1';

  foreach kw in array coalesce(p_include, '{}') loop
    continue when kw = '';
    v_sql := v_sql || ' and ' || _search_match_sql(kw, p_scope);
  end loop;

  foreach kw in array coalesce(p_exclude, '{}') loop
    continue when kw = '';
    v_sql := v_sql || ' and not ' || _search_match_sql(kw, p_scope);
  end loop;

  if p_category is not null then
    v_sql := v_sql || format(' and m.category = %L', p_category);
  end if;
  if p_priority is not null then
    v_sql := v_sql || format(' and m.priority = %L', p_priority);
  end if;
  if p_status is not null then
    v_sql := v_sql || format(' and m.status = %L', p_status);
  end if;
  if p_company is not null then
    v_sql := v_sql || format(' and m.company_name = %L', p_company);
  end if;
  if p_from is not null then
    v_sql := v_sql || format(' and m.received_at >= %L', p_from);
  end if;
  if p_to is not null then
    v_sql := v_sql || format(' and m.received_at <= %L', p_to);
  end if;

  v_sql := v_sql || format(' order by m.received_at desc nulls last limit %s offset %s',
                           p_limit, p_offset);

  return query execute v_sql using p_tenant_id;
end;
$$;
```

- [ ] **Step 2: 型定義を更新**

`src/types/database.ts` の `mails` の `Row` / `Insert` / `Update` それぞれに追加:

```ts
          shared_urls: string[] | null;
          company_name: string | null;
```

（`Insert` / `Update` では `shared_urls?: string[] | null;` `company_name?: string | null;`）

`attachments` の後に `sender_companies` テーブル型を追加:

```ts
      sender_companies: {
        Row: {
          id: string;
          tenant_id: string;
          domain: string;
          company_name: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          tenant_id: string;
          domain: string;
          company_name: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          tenant_id?: string;
          domain?: string;
          company_name?: string;
          created_at?: string;
        };
      };
```

- [ ] **Step 3: SQL の静的確認**

ローカルに Supabase CLI 環境があれば `supabase db reset` で 00001→00005 が通ることを確認。無ければ SQL を目視レビュー（特に `_search_match_sql` の quote と `returns table` のカラム順 = 動的 SELECT のカラム順の一致）し、適用は Supabase ダッシュボードの SQL Editor で行う想定であることを PR 説明に書く。

Run: `npx tsc --noEmit`
Expected: PASS（型定義変更でエラーが出ないこと）

- [ ] **Step 4: コミット**

```bash
git add supabase/migrations/00005_search_and_classification.sql src/types/database.ts
git commit -m "feat: search_mails RPC・pg_trgmインデックス・sender_companiesテーブルを追加"
```

---

### Task 3: 検索 API を RPC 呼び出しに置換

**Files:**
- Modify: `src/app/api/mails/route.ts`（全面書き換え）

**Interfaces:**
- Consumes: `parseSearchQuery` / `escapeLikePattern`（Task 1）、RPC `search_mails`（Task 2）
- Produces: `GET /api/mails?q=&scope=&category=&priority=&status=&company=&from=&to=&page=&limit=` → `{ mails, total, page, limit }`（レスポンス形は現行互換）

- [ ] **Step 1: route.ts を書き換える**

`src/app/api/mails/route.ts` 全体:

```ts
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/server";
import { createSupabaseServer } from "@/lib/supabase/auth-server";
import { parseSearchQuery, escapeLikePattern } from "@/lib/search/parse-query";

const VALID_SCOPES = ["all", "subject", "subject_body", "sender"] as const;
type Scope = (typeof VALID_SCOPES)[number];

export async function GET(request: NextRequest) {
  const supabase = await createSupabaseServer();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: profile } = await supabaseAdmin
    .from("profiles")
    .select("tenant_id")
    .eq("id", user.id)
    .single();

  if (!profile?.tenant_id) {
    return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
  }

  const { searchParams } = new URL(request.url);
  const q = searchParams.get("q") || "";
  const scopeParam = searchParams.get("scope") || "all";
  const scope: Scope = (VALID_SCOPES as readonly string[]).includes(scopeParam)
    ? (scopeParam as Scope)
    : "all";
  const category = searchParams.get("category") || "";
  const priority = searchParams.get("priority") || "";
  const status = searchParams.get("status") || "";
  const company = searchParams.get("company") || "";
  const from = searchParams.get("from") || "";
  const to = searchParams.get("to") || "";
  const page = parseInt(searchParams.get("page") || "1", 10);
  const limit = parseInt(searchParams.get("limit") || "50", 10);

  const { include, exclude } = parseSearchQuery(q);

  const { data, error } = await supabaseAdmin.rpc("search_mails", {
    p_tenant_id: profile.tenant_id,
    p_include: include.map(escapeLikePattern),
    p_exclude: exclude.map(escapeLikePattern),
    p_scope: scope,
    p_category: category || null,
    p_priority: priority || null,
    p_status: status || null,
    p_company: company || null,
    p_from: from || null,
    p_to: to || null,
    p_limit: limit,
    p_offset: (page - 1) * limit,
  });

  if (error) {
    console.error("Failed to fetch mails:", error);
    return NextResponse.json({ error: "Failed to fetch mails" }, { status: 500 });
  }

  const rows = data ?? [];
  const total = rows.length > 0 ? Number(rows[0].total_count) : 0;
  // total_count はウィンドウ関数の値なのでレスポンスからは除外する
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const mails = rows.map(({ total_count, ...mail }: Record<string, unknown>) => mail);

  return NextResponse.json({ mails, total, page, limit });
}
```

既知の制限（許容）: ページ範囲外まで送ると rows が空になり total が 0 と返る。ページネーション UI は total に基づいてページ数を出すため通常操作では起きない。

- [ ] **Step 2: ビルドと手動確認**

Run: `npx tsc --noEmit && npm run lint`
Expected: PASS

マイグレーション適用済みの環境があれば `npm run dev` でダッシュボードを開き、(1) キーワードなし一覧、(2) `Java -募集` のようなマイナス検索、(3) カテゴリフィルタ併用、が動くことを確認。

- [ ] **Step 3: コミット**

```bash
git add src/app/api/mails/route.ts
git commit -m "feat: 検索APIをsearch_mails RPC呼び出しに置換（AND・マイナス・範囲指定対応）"
```

---

### Task 4: 検索 UI（範囲セレクタ・構文ヘルプ）

**Files:**
- Modify: `src/components/mail-filters.tsx`
- Modify: `src/app/dashboard/page.tsx`

**Interfaces:**
- Consumes: `GET /api/mails` の `scope` パラメータ（Task 3）
- Produces: `MailFilters` の新 props `scope: string` / `onScopeChange: (v: string) => void`（company 系 props は Task 12 で追加。この時点では追加しない）

- [ ] **Step 1: mail-filters.tsx に検索範囲セレクタと構文ヘルプを追加**

props 型に追加:

```ts
  scope: string;
  onScopeChange: (v: string) => void;
```

定数を追加:

```ts
const scopes = [
  { value: "all", label: "すべて（件名・本文・送信者・添付）" },
  { value: "subject", label: "件名のみ" },
  { value: "subject_body", label: "件名＋本文" },
  { value: "sender", label: "送信者" },
];
```

検索ボックスのブロックを次に置換（placeholder 変更 + 範囲セレクタ + ヘルプ文言）:

```tsx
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
```

`hasFilters` の条件に `scope !== "all"` を加え、クリア時に scope も戻す（`onClear` は親側でリセット）。

- [ ] **Step 2: dashboard/page.tsx に scope の状態管理を追加**

`query` などと同様に追加:

```ts
  const [scope, setScope] = useState("all");
```

- localStorage 復元 useEffect に `setScope(localStorage.getItem("mail_scope") || "all");`
- 保存 useEffect の依存と本体に `localStorage.setItem("mail_scope", scope);` と `scope` を追加
- ページリセット useEffect の依存配列に `scope` を追加
- `fetchMails` 内に `if (scope !== "all") params.set("scope", scope);` を追加し、依存配列に `scope` を追加
- `<MailFilters>` に `scope={scope}` `onScopeChange={setScope}` を渡し、`onClear` に `setScope("all");` を追加

- [ ] **Step 3: 確認**

Run: `npx tsc --noEmit && npm run lint`
Expected: PASS

`npm run dev` で「件名のみ」を選んで検索し、本文だけにヒットするメールが出ないことを確認。

- [ ] **Step 4: コミット**

```bash
git add src/components/mail-filters.tsx src/app/dashboard/page.tsx
git commit -m "feat: 検索範囲セレクタと検索構文ヘルプを追加"
```

---

### Task 5: カテゴリ分類のスコアリング化 + ルールをデフォルトに

**Files:**
- Modify: `src/lib/classify-mail.ts`
- Test: `src/lib/classify-mail.test.ts`

**Interfaces:**
- Produces: `classifyByRule(subject: string, body: string): ClassifyResult` を **export**（現在は非公開関数。再分類 API とテストが使う）
- 変更: `classifyMail` のデフォルトモードが `rule` になる（`CLASSIFY_MODE=ai` 指定時のみ AI）

- [ ] **Step 1: 失敗するテストを書く**

`src/lib/classify-mail.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { classifyByRule } from "./classify-mail";

describe("classifyByRule カテゴリ判定（スコアリング）", () => {
  it("【要員】件名は本文に案件語があっても人材関連になる", () => {
    const r = classifyByRule(
      "【要員】Javaエンジニアのご紹介（即日稼働可能）",
      "お世話になっております。弊社要員のご紹介です。開発案件がございましたらご連絡ください。"
    );
    expect(r.category).toBe("人材関連");
  });

  it("【案件】件名はエンジニア募集本文でも案件・プロジェクトになる", () => {
    const r = classifyByRule(
      "【案件】金融系システム開発 Javaエンジニア募集",
      "常駐案件です。商流：エンド直。フルリモート可。"
    );
    expect(r.category).toBe("案件・プロジェクト");
  });

  it("スキルシート送付メールは人材関連になる", () => {
    const r = classifyByRule(
      "スキルシート送付の件",
      "ご依頼いただいた技術者のスキルシートをお送りします。単価は別途ご相談ください。"
    );
    expect(r.category).toBe("人材関連");
  });

  it("どのキーワードにも該当しなければその他", () => {
    const r = classifyByRule("週末の飲み会について", "金曜19時からです。");
    expect(r.category).toBe("その他");
  });

  it("優先度: 至急を含むと高", () => {
    const r = classifyByRule("【至急】ご確認ください", "本日中にお願いします。");
    expect(r.priority).toBe("高");
  });

  it("優先度: 依頼語のみは中・要対応フラグが立つ", () => {
    const r = classifyByRule("資料のご確認", "ご確認ください。");
    expect(r.priority).toBe("中");
    expect(r.action_required).toBe(true);
  });

  it("本文3000文字以降のキーワードは加点されない", () => {
    const padding = "あ".repeat(3000);
    const r = classifyByRule("こんにちは", `${padding}要員 スキルシート 技術者`);
    expect(r.category).toBe("その他");
  });
});
```

- [ ] **Step 2: テストが失敗することを確認**

Run: `npx vitest run src/lib/classify-mail.test.ts`
Expected: FAIL（`classifyByRule` が export されていない）

- [ ] **Step 3: classify-mail.ts のルール部分を書き換える**

`categoryRules`〜`classifyByRule` を以下に置換（AI 部分・型・`classifyMail` の構造は維持）:

```ts
// カテゴリ判定はスコアリング方式:
// 件名ヒット2点・本文（先頭3000文字）ヒット1点で加点し、最高得点のカテゴリを採用。
// 同点は配列定義順を優先。0点は「その他」。
const categoryRules: { keywords: string[]; category: string }[] = [
  {
    category: "人材関連",
    keywords: [
      "スキルシート", "経歴書", "職務経歴", "技術経歴", "要員", "要員情報",
      "人材", "人財", "技術者", "エンジニア", "営業支援", "弊社社員", "弊社要員",
      "BP", "パートナー", "単価", "稼働可能", "即日稼働", "アサイン", "稼働", "参画",
    ],
  },
  {
    category: "案件・プロジェクト",
    keywords: [
      "案件", "案件情報", "案件のご紹介", "募集", "急募", "商流", "常駐",
      "リモート可", "フルリモート", "面談", "精算幅", "プロジェクト", "PJ",
      "開発", "構築", "運用", "保守", "要件定義",
    ],
  },
  {
    category: "アンケート・調査",
    keywords: ["アンケート", "調査", "回答", "ヒアリング", "フィードバック"],
  },
  {
    category: "営業・受注",
    keywords: ["見積", "契約", "受注", "発注", "請求", "納品", "商談", "提案"],
  },
];

const BODY_SCORE_LIMIT = 3000;

const urgencyKeywords = ["至急", "緊急", "急ぎ", "ASAP", "本日中", "今日中", "明日まで"];
const actionKeywords = ["ご確認ください", "ご対応", "ご返信", "お願い", "依頼", "要回答"];

export function classifyByRule(subject: string, body: string): ClassifyResult {
  const bodyHead = body.slice(0, BODY_SCORE_LIMIT);

  let category = "その他";
  let bestScore = 0;
  for (const rule of categoryRules) {
    let score = 0;
    for (const kw of rule.keywords) {
      if (subject.includes(kw)) score += 2;
      if (bodyHead.includes(kw)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      category = rule.category;
    }
  }

  const originalText = `${subject} ${bodyHead}`;

  let priority = "低";
  if (urgencyKeywords.some((kw) => originalText.includes(kw))) {
    priority = "高";
  } else if (actionKeywords.some((kw) => originalText.includes(kw))) {
    priority = "中";
  }

  const actionRequired = actionKeywords.some((kw) => originalText.includes(kw));

  const summary = subject.slice(0, 50) || "(件名なし)";

  const tags: string[] = [];
  if (originalText.includes("スキルシート") || originalText.includes("経歴書")) tags.push("スキルシート");
  if (originalText.includes("見積")) tags.push("見積");
  if (originalText.includes("契約")) tags.push("契約");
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
```

`classifyMail` のデフォルトを変更:

```ts
  const mode = process.env.CLASSIFY_MODE || "rule";

  if (mode === "ai") {
    return classifyByAI(subject, body, sender);
  }

  return classifyByRule(subject, body);
```

- [ ] **Step 4: テストが通ることを確認**

Run: `npx vitest run src/lib/classify-mail.test.ts`
Expected: PASS

注意: 「【要員】…」テストが同点で落ちる場合はキーワードの重み付けを直すのではなく、テストの期待が仕様（件名2点）と合っているか先に確認する。

- [ ] **Step 5: コミット**

```bash
git add src/lib/classify-mail.ts src/lib/classify-mail.test.ts
git commit -m "feat: カテゴリ分類をスコアリング方式に変更しルールベースをデフォルト化"
```

---

### Task 6: スキルシート判別のルールベース実装

**Files:**
- Create: `src/lib/attachments/tech-keywords.ts`
- Create: `src/lib/attachments/classify-skillsheet-rule.ts`
- Test: `src/lib/attachments/classify-skillsheet-rule.test.ts`

**Interfaces:**
- Consumes: `SkillsheetResult` 型（`./classify-skillsheet` から import。AI 実装は変更しない）
- Produces: `classifySkillsheetByRule(extractedText: string, fileName: string, reference?: Date): SkillsheetResult`
- Produces: `extractSkills(text: string): string[]`（テスト用に export）

- [ ] **Step 1: 技術キーワード辞書を作る**

`src/lib/attachments/tech-keywords.ts`:

```ts
// スキル抽出用の技術キーワード辞書。表示にも使うため表記はそのまま保持する
export const TECH_KEYWORDS: string[] = [
  // 言語
  "Java", "JavaScript", "TypeScript", "Python", "Ruby", "PHP", "Go", "Rust",
  "Kotlin", "Swift", "Objective-C", "C言語", "C++", "C#", "Scala", "Perl",
  "VB.NET", "VBA", "COBOL", "PL/SQL", "SQL", "HTML", "CSS", "Dart", "R言語",
  // フロントエンド
  "React", "Next.js", "Vue", "Nuxt", "Angular", "Svelte", "jQuery",
  // バックエンド・FW
  "Node.js", "Express", "NestJS", "Spring", "Spring Boot", "Struts",
  "Ruby on Rails", "Laravel", "Symfony", "CakePHP", "Django", "Flask",
  "FastAPI", ".NET", "ASP.NET", "Unity", "Flutter", "React Native",
  // クラウド・インフラ
  "AWS", "Azure", "GCP", "EC2", "S3", "Lambda", "RDS", "DynamoDB",
  "CloudFormation", "Terraform", "Ansible", "Docker", "Kubernetes",
  "OpenShift", "VMware", "Hyper-V",
  // DB・ミドルウェア
  "MySQL", "PostgreSQL", "Oracle", "SQL Server", "MongoDB", "Redis",
  "Elasticsearch", "Kafka", "RabbitMQ", "Apache", "Nginx", "Tomcat", "IIS",
  // ツール・その他
  "Git", "GitHub", "GitLab", "Subversion", "SVN", "Jenkins", "CircleCI",
  "GitHub Actions", "JIRA", "Confluence", "Backlog", "Redmine",
  "Linux", "Windows Server", "Salesforce", "SAP", "kintone",
  "Power BI", "Tableau", "Snowflake", "BigQuery", "Databricks",
  "機械学習", "深層学習", "データ分析", "データ基盤", "ネットワーク構築",
  "サーバー構築", "セキュリティ診断",
];
```

- [ ] **Step 2: 失敗するテストを書く**

`src/lib/attachments/classify-skillsheet-rule.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { classifySkillsheetByRule, extractSkills } from "./classify-skillsheet-rule";

const SKILLSHEET_TEXT = `
氏名：山田 太郎
年齢：32歳
性別：男
最寄駅：大阪駅
稼働開始：2026年8月〜
経験年数：10年
自己PR：JavaとSpring Bootでの開発が得意です。AWSも3年。
`;

describe("classifySkillsheetByRule", () => {
  it("ファイル名と本文マーカーが揃えばスキルシートと判定する", () => {
    const r = classifySkillsheetByRule(SKILLSHEET_TEXT, "スキルシート_山田.xlsx");
    expect(r.is_skillsheet).toBe(true);
  });

  it("マーカーが3つ以上あればファイル名が無関係でも判定する", () => {
    const r = classifySkillsheetByRule(SKILLSHEET_TEXT, "document.pdf");
    expect(r.is_skillsheet).toBe(true);
  });

  it("マーカーが少ない一般文書はスキルシートではない", () => {
    const r = classifySkillsheetByRule(
      "来週の定例会議の議事録です。参加者：営業部一同",
      "議事録.docx"
    );
    expect(r.is_skillsheet).toBe(false);
    expect(r.skills).toEqual([]);
  });

  it("氏名行から人名を抽出する", () => {
    const r = classifySkillsheetByRule(SKILLSHEET_TEXT, "スキルシート.xlsx");
    expect(r.person_name).toBe("山田");
  });

  it("稼働行から開始時期を抽出する（YYYY年M月 → 月初日）", () => {
    const r = classifySkillsheetByRule(SKILLSHEET_TEXT, "スキルシート.xlsx");
    expect(r.available_from).toBe("2026-08-01");
  });

  it("即日は基準日を返す", () => {
    const text = "氏名：佐藤\n最寄駅：新宿\n経験年数：5年\n稼働：即日可能";
    const r = classifySkillsheetByRule(text, "経歴書.xlsx", new Date("2026-07-06"));
    expect(r.available_from).toBe("2026-07-06");
  });
});

describe("extractSkills", () => {
  it("辞書にある技術を抽出する", () => {
    expect(extractSkills("JavaとSpring Boot、AWSの経験があります")).toEqual(
      expect.arrayContaining(["Java", "Spring Boot", "AWS"])
    );
  });

  it("短い語は単語境界を考慮する（GoingはGoにならない）", () => {
    expect(extractSkills("Going to school")).not.toContain("Go");
    expect(extractSkills("Go言語での開発")).toContain("Go");
  });

  it("C++やC#を正しく抽出する", () => {
    const skills = extractSkills("C++とC#の経験あり");
    expect(skills).toContain("C++");
    expect(skills).toContain("C#");
  });
});
```

- [ ] **Step 3: テストが失敗することを確認**

Run: `npx vitest run src/lib/attachments/classify-skillsheet-rule.test.ts`
Expected: FAIL（モジュールが存在しない）

- [ ] **Step 4: 実装を書く**

`src/lib/attachments/classify-skillsheet-rule.ts`:

```ts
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
  "最寄駅", "最寄り駅", "稼働", "参画", "経験年数", "保有資格", "資格",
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
  return found;
}

function extractPersonName(head: string): string | null {
  const m = head.match(/氏\s*名[:：]?\s*([^\s\n:：（(]{1,20})/);
  return m ? m[1] : null;
}

function toIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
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
```

- [ ] **Step 5: テストが通ることを確認**

Run: `npx vitest run src/lib/attachments/classify-skillsheet-rule.test.ts`
Expected: PASS

- [ ] **Step 6: コミット**

```bash
git add src/lib/attachments/tech-keywords.ts src/lib/attachments/classify-skillsheet-rule.ts src/lib/attachments/classify-skillsheet-rule.test.ts
git commit -m "feat: スキルシート判別のルールベース実装を追加"
```

---

### Task 7: 外部共有URLの抽出

**Files:**
- Create: `src/lib/import/extract-shared-urls.ts`
- Test: `src/lib/import/extract-shared-urls.test.ts`

**Interfaces:**
- Produces: `extractSharedUrls(bodyText: string): string[]`（重複除去済み・最大20件）

- [ ] **Step 1: 失敗するテストを書く**

`src/lib/import/extract-shared-urls.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { extractSharedUrls } from "./extract-shared-urls";

describe("extractSharedUrls", () => {
  it("Googleスプレッドシートの共有URLを抽出する", () => {
    const body = "スキルシートはこちらです。\nhttps://docs.google.com/spreadsheets/d/abc123/edit#gid=0\nよろしくお願いします。";
    expect(extractSharedUrls(body)).toEqual([
      "https://docs.google.com/spreadsheets/d/abc123/edit#gid=0",
    ]);
  });

  it("対象外のURLは抽出しない", () => {
    const body = "弊社HP: https://www.example.co.jp/company をご覧ください";
    expect(extractSharedUrls(body)).toEqual([]);
  });

  it("複数サービスのURLを抽出し重複を除く", () => {
    const body = [
      "https://drive.google.com/file/d/xyz/view",
      "https://gigafile.nu/abc-def",
      "https://drive.google.com/file/d/xyz/view",
      "https://sub.sharepoint.com/sites/doc",
    ].join("\n");
    expect(extractSharedUrls(body)).toEqual([
      "https://drive.google.com/file/d/xyz/view",
      "https://gigafile.nu/abc-def",
      "https://sub.sharepoint.com/sites/doc",
    ]);
  });

  it("行末の句読点や閉じ括弧を含めない", () => {
    const body = "資料（https://www.dropbox.com/s/abc/file.xlsx）です。";
    expect(extractSharedUrls(body)).toEqual([
      "https://www.dropbox.com/s/abc/file.xlsx",
    ]);
  });

  it("類似ドメイン（evil-dropbox.com.attacker.jp等）にはマッチしない", () => {
    const body = "https://dropbox.com.attacker.jp/s/abc";
    expect(extractSharedUrls(body)).toEqual([]);
  });
});
```

- [ ] **Step 2: テストが失敗することを確認**

Run: `npx vitest run src/lib/import/extract-shared-urls.test.ts`
Expected: FAIL（モジュールが存在しない）

- [ ] **Step 3: 実装を書く**

`src/lib/import/extract-shared-urls.ts`:

```ts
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
```

- [ ] **Step 4: テストが通ることを確認**

Run: `npx vitest run src/lib/import/extract-shared-urls.test.ts`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add src/lib/import/extract-shared-urls.ts src/lib/import/extract-shared-urls.test.ts
git commit -m "feat: 外部共有サービスURLの抽出を追加"
```

---

### Task 8: 会社名マッチング + 会社マッピング API

**Files:**
- Create: `src/lib/import/company-match.ts`
- Test: `src/lib/import/company-match.test.ts`
- Create: `src/app/api/settings/companies/route.ts`

**Interfaces:**
- Produces: `type CompanyMapping = { domain: string; company_name: string }`
- Produces: `lookupCompanyName(senderEmail: string, mappings: CompanyMapping[]): string | null`
- Produces: `GET /api/settings/companies` → `{ companies: [{id, domain, company_name}] }` / `POST` body `{domain, companyName}` / `DELETE ?id=`

- [ ] **Step 1: 失敗するテストを書く**

`src/lib/import/company-match.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { lookupCompanyName } from "./company-match";

const MAPPINGS = [
  { domain: "example.co.jp", company_name: "株式会社Example" },
  { domain: "@hoge.jp", company_name: "ホゲ株式会社" },
];

describe("lookupCompanyName", () => {
  it("送信者アドレスのドメインでマッチする", () => {
    expect(lookupCompanyName("taro@example.co.jp", MAPPINGS)).toBe("株式会社Example");
  });

  it("表示名付きアドレス形式（Name <a@b>）からドメインを取り出す", () => {
    expect(lookupCompanyName('"田中 太郎" <tanaka@example.co.jp>', MAPPINGS)).toBe("株式会社Example");
  });

  it("サブドメインは親ドメインの定義にマッチする", () => {
    expect(lookupCompanyName("info@mail.example.co.jp", MAPPINGS)).toBe("株式会社Example");
  });

  it("@付きで登録されたドメインもマッチする", () => {
    expect(lookupCompanyName("a@hoge.jp", MAPPINGS)).toBe("ホゲ株式会社");
  });

  it("後方一致の誤マッチはしない（myexample.co.jp ≠ example.co.jp）", () => {
    expect(lookupCompanyName("a@myexample.co.jp", MAPPINGS)).toBeNull();
  });

  it("大文字小文字を無視する", () => {
    expect(lookupCompanyName("A@EXAMPLE.CO.JP", MAPPINGS)).toBe("株式会社Example");
  });

  it("マッチしなければ null", () => {
    expect(lookupCompanyName("a@unknown.jp", MAPPINGS)).toBeNull();
  });
});
```

- [ ] **Step 2: テストが失敗することを確認**

Run: `npx vitest run src/lib/import/company-match.test.ts`
Expected: FAIL

- [ ] **Step 3: 実装を書く**

`src/lib/import/company-match.ts`:

```ts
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
```

- [ ] **Step 4: テストが通ることを確認**

Run: `npx vitest run src/lib/import/company-match.test.ts`
Expected: PASS

- [ ] **Step 5: 会社マッピング API を作る**

`src/app/api/settings/companies/route.ts`:

```ts
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/server";
import { createSupabaseServer } from "@/lib/supabase/auth-server";

async function getTenantId(): Promise<string | null> {
  const supabase = await createSupabaseServer();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;

  const { data: profile } = await supabaseAdmin
    .from("profiles")
    .select("tenant_id")
    .eq("id", user.id)
    .single();

  return profile?.tenant_id || null;
}

export async function GET() {
  const tenantId = await getTenantId();
  if (!tenantId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data, error } = await supabaseAdmin
    .from("sender_companies")
    .select("id, domain, company_name")
    .eq("tenant_id", tenantId)
    .order("company_name");

  if (error) {
    return NextResponse.json({ error: "Failed to fetch" }, { status: 500 });
  }
  return NextResponse.json({ companies: data || [] });
}

export async function POST(request: NextRequest) {
  const tenantId = await getTenantId();
  if (!tenantId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json();
  const domain = String(body.domain || "").toLowerCase().trim().replace(/^@/, "");
  const companyName = String(body.companyName || "").trim();

  if (!domain || !companyName) {
    return NextResponse.json({ error: "domain と companyName は必須です" }, { status: 400 });
  }
  if (!/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(domain)) {
    return NextResponse.json({ error: "ドメインの形式が不正です" }, { status: 400 });
  }

  const { data, error } = await supabaseAdmin
    .from("sender_companies")
    .upsert(
      { tenant_id: tenantId, domain, company_name: companyName },
      { onConflict: "tenant_id,domain" }
    )
    .select("id, domain, company_name")
    .single();

  if (error) {
    return NextResponse.json({ error: "Failed to save" }, { status: 500 });
  }
  return NextResponse.json({ company: data });
}

export async function DELETE(request: NextRequest) {
  const tenantId = await getTenantId();
  if (!tenantId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const id = new URL(request.url).searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "id は必須です" }, { status: 400 });
  }

  const { error } = await supabaseAdmin
    .from("sender_companies")
    .delete()
    .eq("id", id)
    .eq("tenant_id", tenantId);

  if (error) {
    return NextResponse.json({ error: "Failed to delete" }, { status: 500 });
  }
  return NextResponse.json({ message: "Deleted" });
}
```

- [ ] **Step 6: 確認とコミット**

Run: `npx tsc --noEmit && npm run lint && npm test`
Expected: PASS

```bash
git add src/lib/import/company-match.ts src/lib/import/company-match.test.ts src/app/api/settings/companies/route.ts
git commit -m "feat: ドメイン→社名マッチングと会社マッピングAPIを追加"
```

---

### Task 9: 取り込みパイプラインへの統合

**Files:**
- Modify: `src/lib/import/parse-email.ts`（`classifyAndSave` を書き換え）
- Modify: `src/app/api/attachments/process/route.ts`（AI 呼び出しをモード切替に）

**Interfaces:**
- Consumes: `classifySkillsheetByRule`（Task 6）、`extractSharedUrls`（Task 7）、`lookupCompanyName`（Task 8）
- Produces: `classifyAndSave` の戻り値・引数は現行互換（呼び出し元 4 route の変更不要）

- [ ] **Step 1: parse-email.ts の classifyAndSave を書き換える**

import を追加:

```ts
import { classifySkillsheetByRule } from "@/lib/attachments/classify-skillsheet-rule";
import { extractSharedUrls } from "@/lib/import/extract-shared-urls";
import { lookupCompanyName } from "@/lib/import/company-match";
import type { SkillsheetResult } from "@/lib/attachments/classify-skillsheet";
```

`classifyAndSave` の「AI分類」コメント行から添付保存ループまでを以下に置換（メルマガ判定・重複チェックは現行のまま）:

```ts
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

  const { data: companyMappings } = await supabaseAdmin
    .from("sender_companies")
    .select("domain, company_name")
    .eq("tenant_id", tenantId);
  const companyName = lookupCompanyName(email.sender, companyMappings || []);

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
      { onConflict: "message_id", ignoreDuplicates: true }
    )
    .select("id")
    .single();

  // upsert + ignoreDuplicates の場合、重複時は data が null になる
  if (!mail) {
    const { data: existing } = await supabaseAdmin
      .from("mails")
      .select("id")
      .eq("message_id", email.messageId)
      .single();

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
```

- [ ] **Step 2: attachments/process/route.ts をモード切替にする**

import 追加と分類呼び出しの変更:

```ts
import { classifySkillsheetByRule } from "@/lib/attachments/classify-skillsheet-rule";
```

`// Claude API でスキルシート分類` の行を含む呼び出しを置換:

```ts
    // スキルシート判別（デフォルトはルールベース。CLASSIFY_MODE=ai のときのみ Claude API）
    const result =
      process.env.CLASSIFY_MODE === "ai"
        ? await classifySkillsheet(text, attachment.file_name || "unknown")
        : classifySkillsheetByRule(text, attachment.file_name || "unknown");
```

- [ ] **Step 3: 確認**

Run: `npx tsc --noEmit && npm run lint && npm test`
Expected: PASS

`npm run dev` で `import` ページから .eml をアップロードし、(1) スキルシート添付メールに「スキルシート」タグが付く、(2) スプレッドシートURL入りメールに「外部共有リンク」タグと shared_urls が付く（DB か詳細画面で確認）、(3) sender_companies 登録済みドメインで company_name が入る、ことを確認。

- [ ] **Step 4: コミット**

```bash
git add src/lib/import/parse-email.ts src/app/api/attachments/process/route.ts
git commit -m "feat: 取り込み時にスキルシート判別・共有URL抽出・社名付与を実行"
```

---

### Task 10: 再分類バックフィル API

**Files:**
- Create: `src/app/api/mails/reclassify/route.ts`

**Interfaces:**
- Consumes: `classifyByRule`（Task 5）、`classifySkillsheetByRule`（Task 6）、`extractSharedUrls`（Task 7）、`lookupCompanyName`（Task 8）
- Produces: `POST /api/mails/reclassify` body `{ offset?: number }` → `{ processed, total, nextOffset, hasMore }`（設定画面がループ呼び出しする）

- [ ] **Step 1: route.ts を書く**

`src/app/api/mails/reclassify/route.ts`:

```ts
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/server";
import { createSupabaseServer } from "@/lib/supabase/auth-server";
import { classifyByRule } from "@/lib/classify-mail";
import { classifySkillsheetByRule } from "@/lib/attachments/classify-skillsheet-rule";
import { extractSharedUrls } from "@/lib/import/extract-shared-urls";
import { lookupCompanyName } from "@/lib/import/company-match";

// Vercel のタイムアウト内に収まるよう1リクエストの処理件数を絞り、
// クライアント側が hasMore を見てループ呼び出しする
const BATCH_SIZE = 200;
const UPDATE_CONCURRENCY = 20;

export async function POST(request: NextRequest) {
  const supabase = await createSupabaseServer();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: profile } = await supabaseAdmin
    .from("profiles")
    .select("tenant_id")
    .eq("id", user.id)
    .single();

  if (!profile?.tenant_id) {
    return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
  }
  const tenantId = profile.tenant_id;

  const body = await request.json().catch(() => ({}));
  const offset = Math.max(0, parseInt(String(body.offset ?? 0), 10) || 0);

  // created_at 昇順は再分類で変化しないため offset ページングが安定する
  const { data: mails, count, error } = await supabaseAdmin
    .from("mails")
    .select("id, subject, body_text, sender, tags", { count: "exact" })
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: true })
    .range(offset, offset + BATCH_SIZE - 1);

  if (error) {
    return NextResponse.json({ error: "Failed to fetch mails" }, { status: 500 });
  }

  const { data: companyMappings } = await supabaseAdmin
    .from("sender_companies")
    .select("domain, company_name")
    .eq("tenant_id", tenantId);

  const mailIds = (mails || []).map((m: { id: string }) => m.id);
  const { data: attachments } = mailIds.length
    ? await supabaseAdmin
        .from("attachments")
        .select("id, mail_id, file_name, extracted_text")
        .in("mail_id", mailIds)
    : { data: [] };

  type Att = { id: string; mail_id: string; file_name: string | null; extracted_text: string | null };
  const attsByMail = new Map<string, Att[]>();
  for (const att of (attachments || []) as Att[]) {
    const list = attsByMail.get(att.mail_id) || [];
    list.push(att);
    attsByMail.set(att.mail_id, list);
  }

  let processed = 0;

  const reclassifyOne = async (mail: {
    id: string;
    subject: string | null;
    body_text: string | null;
    sender: string | null;
  }) => {
    const classification = classifyByRule(mail.subject || "", mail.body_text || "");
    const sharedUrls = extractSharedUrls(mail.body_text || "");
    const companyName = lookupCompanyName(mail.sender || "", companyMappings || []);

    let hasSkillsheet = false;
    for (const att of attsByMail.get(mail.id) || []) {
      if (!att.extracted_text) continue;
      const result = classifySkillsheetByRule(att.extracted_text, att.file_name || "unknown");
      if (result.is_skillsheet) hasSkillsheet = true;
      await supabaseAdmin
        .from("attachments")
        .update({
          structured_data: result as unknown as Record<string, unknown>,
          person_name: result.person_name,
          skills: result.skills.length ? result.skills : null,
          available_from: result.available_from,
        })
        .eq("id", att.id);
    }

    const tags = [...classification.tags];
    if (sharedUrls.length > 0 && !tags.includes("外部共有リンク")) tags.push("外部共有リンク");
    if (hasSkillsheet && !tags.includes("スキルシート")) tags.push("スキルシート");

    // status はユーザー操作の結果なので更新しない
    await supabaseAdmin
      .from("mails")
      .update({
        category: classification.category,
        priority: classification.priority,
        body_summary: classification.summary,
        action_required: classification.action_required,
        tags,
        shared_urls: sharedUrls.length > 0 ? sharedUrls : null,
        company_name: companyName,
      })
      .eq("id", mail.id);

    processed++;
  };

  const targets = (mails || []) as Parameters<typeof reclassifyOne>[0][];
  for (let i = 0; i < targets.length; i += UPDATE_CONCURRENCY) {
    const chunk = targets.slice(i, i + UPDATE_CONCURRENCY);
    const results = await Promise.allSettled(chunk.map(reclassifyOne));
    for (const r of results) {
      if (r.status === "rejected") console.error("Reclassify failed:", r.reason);
    }
  }

  const total = count ?? 0;
  const nextOffset = offset + BATCH_SIZE;

  return NextResponse.json({
    processed,
    total,
    nextOffset,
    hasMore: nextOffset < total,
  });
}
```

- [ ] **Step 2: 確認**

Run: `npx tsc --noEmit && npm run lint`
Expected: PASS

環境があれば `curl` または後続タスクの設定 UI から実行し、既存メールのカテゴリ・タグ・company_name が更新され、status が変わらないことを確認。

- [ ] **Step 3: コミット**

```bash
git add src/app/api/mails/reclassify/route.ts
git commit -m "feat: 既存メールへのルール再適用APIを追加"
```

---

### Task 11: 設定画面（会社マッピング CRUD + ルール再適用）

**Files:**
- Modify: `src/app/settings/page.tsx`

**Interfaces:**
- Consumes: `GET/POST/DELETE /api/settings/companies`（Task 8）、`POST /api/mails/reclassify`（Task 10）

- [ ] **Step 1: 会社マッピングセクションを追加**

`settings/page.tsx` に state と型を追加:

```ts
type Company = { id: string; domain: string; company_name: string };
```

```ts
  const [companies, setCompanies] = useState<Company[]>([]);
  const [newDomain, setNewDomain] = useState("");
  const [newCompanyName, setNewCompanyName] = useState("");
  const [companyError, setCompanyError] = useState("");
```

初期ロードの useEffect 内（tenant fetch と並列でよい）:

```ts
    fetch("/api/settings/companies")
      .then((res) => (res.ok ? res.json() : { companies: [] }))
      .then((data) => setCompanies(data.companies || []))
      .catch(console.error);
```

ハンドラ:

```ts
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
    const res = await fetch(`/api/settings/companies?id=${id}`, { method: "DELETE" });
    if (res.ok) setCompanies((prev) => prev.filter((c) => c.id !== id));
  };
```

JSX（インポートフィルターのセクションの後に追加）:

```tsx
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
```

- [ ] **Step 2: ルール再適用セクションを追加**

state:

```ts
  const [reclassifying, setReclassifying] = useState(false);
  const [reclassifyProgress, setReclassifyProgress] = useState("");
```

ハンドラ（hasMore ループ）:

```ts
  const handleReclassify = async () => {
    if (!confirm("既存メール全件に分類ルール・会社名マッピングを再適用します。よろしいですか？")) return;
    setReclassifying(true);
    setReclassifyProgress("");
    let offset = 0;
    let done = 0;
    try {
      // eslint-disable-next-line no-constant-condition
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
        setReclassifyProgress(`${done} / ${data.total} 件処理済み`);
        if (!data.hasMore) break;
        offset = data.nextOffset;
      }
      setReclassifyProgress(`完了（${done}件）`);
    } finally {
      setReclassifying(false);
    }
  };
```

JSX（会社名マッピングセクションの直後）:

```tsx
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
```

- [ ] **Step 3: 確認**

Run: `npx tsc --noEmit && npm run lint`
Expected: PASS

`npm run dev` で設定画面を開き、(1) 会社の追加・削除、(2) 再適用ボタンの進捗表示、を確認。

- [ ] **Step 4: コミット**

```bash
git add src/app/settings/page.tsx
git commit -m "feat: 設定画面に会社名マッピングとルール再適用を追加"
```

---

### Task 12: 会社フィルタと共有リンク表示

**Files:**
- Modify: `src/components/mail-filters.tsx`
- Modify: `src/app/dashboard/page.tsx`
- Modify: `src/app/dashboard/[id]/page.tsx`

**Interfaces:**
- Consumes: `GET /api/settings/companies`（Task 8）、`GET /api/mails` の `company` パラメータ（Task 3）、`mails.shared_urls`（Task 2）
- Produces: `MailFilters` の新 props `company: string` / `companies: string[]` / `onCompanyChange: (v: string) => void`

- [ ] **Step 1: mail-filters.tsx に会社セレクタを追加**

props に追加:

```ts
  company: string;
  companies: string[];
  onCompanyChange: (v: string) => void;
```

処理状況セレクタの後に追加（登録が無ければ非表示）:

```tsx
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
```

`hasFilters` に `|| company` を追加。

- [ ] **Step 2: dashboard/page.tsx に会社フィルタの状態を追加**

```ts
  const [company, setCompany] = useState("");
  const [companies, setCompanies] = useState<string[]>([]);
```

- 会社一覧の取得（マウント時1回）:

```ts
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
```

- localStorage 復元/保存（キー `mail_co`）、ページリセット依存、`fetchMails` の `if (company) params.set("company", company);` と依存配列、`onClear` での `setCompany("")` を scope と同様に追加
- `<MailFilters>` に `company={company}` `companies={companies}` `onCompanyChange={setCompany}` を渡す

- [ ] **Step 3: メール詳細に共有リンクセクションを追加**

`dashboard/[id]/page.tsx` のタグ表示ブロックの後に追加:

```tsx
          {mail.shared_urls && mail.shared_urls.length > 0 && (
            <div className="mb-4">
              <p className="mb-1 text-xs font-medium text-gray-500">共有リンク</p>
              <ul className="space-y-1">
                {mail.shared_urls.map((url) => (
                  <li key={url}>
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="break-all text-xs text-blue-600 hover:underline"
                    >
                      {url}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
```

会社名も送信者情報の並びに追加:

```tsx
            {mail.company_name && (
              <p><span className="font-medium">会社名:</span> {mail.company_name}</p>
            )}
```

- [ ] **Step 4: 確認とコミット**

Run: `npx tsc --noEmit && npm run lint && npm test`
Expected: PASS

```bash
git add src/components/mail-filters.tsx src/app/dashboard/page.tsx "src/app/dashboard/[id]/page.tsx"
git commit -m "feat: 会社フィルタと共有リンク・会社名表示を追加"
```

---

### Task 13: システム構成・料金想定ドキュメント

**Files:**
- Create: `docs/system-architecture-and-cost.md`

- [ ] **Step 1: ドキュメントを書く**

以下の構成で作成する。数値は 2026-07 時点の公表価格に基づく概算であることを明記する:

1. **システム構成**: Mermaid 図で「メール転送 / Gmail・Outlook OAuth / .eml アップロード → Next.js (Vercel) → Supabase (Postgres + pg_trgm / Storage / Auth) → 検索 UI」を示す。AI 外部送信経路が存在しないこと（`CLASSIFY_MODE=rule` 固定運用）を明記
2. **データ量試算（1日1万件）**:
   - 本文平均 5KB → 約 50MB/日 ≒ 1.5GB/月 ≒ 18GB/年（mails テーブル）
   - pg_trgm GIN インデックスは対象テキストの概ね 1〜2 倍 → DB 合計 40〜55GB/年
   - 添付: 10% のメールに平均 500KB と仮定 → 約 15GB/月 ≒ 180GB/年（Storage）
3. **料金試算（月額）**:
   - Supabase Pro $25（DB 8GB 込み。超過 $0.125/GB/月 → 1年後 DB 45GB なら約 $30/月）
   - Supabase Storage: 100GB 込み、超過 $0.021/GB/月（1年後 180GB なら約 $2/月）
   - Vercel Pro $20/シート
   - メール受信（転送用 inbound）: 利用サービスに応じて別途（例: Cloudflare Email Routing は無料、SendGrid Inbound Parse は Free〜）
   - AI 費用: $0（ルールベースのため）
   - 合計目安: **初年度 $50〜80/月**、以降データ蓄積に比例して DB 従量が増加
4. **スケール限界と次の一手**: DB 100GB 超あたりで (a) 保持期間ポリシー（例: 18ヶ月で本文をアーカイブ）、(b) received_at による月次パーティショニング、(c) 日本語全文検索が必要になったら PGroonga、の順で検討
5. **テスト用小規模メールアカウント**: Google Workspace Business Starter 1 ユーザー（約 ¥950/月）を作成し、実データを転送して精度検証する運用を推奨

- [ ] **Step 2: コミット**

```bash
git add docs/system-architecture-and-cost.md
git commit -m "docs: システム構成と料金想定を追加"
```

---

## 完了後

1. `npm test && npx tsc --noEmit && npm run lint && npm run build` を全て通す（pr-preflight スキル相当）
2. superpowers:requesting-code-review でレビュー
3. マイグレーション 00005 の適用手順（Supabase SQL Editor または CLI）を PR 説明に記載
4. superpowers:finishing-a-development-branch で統合方法を確認
