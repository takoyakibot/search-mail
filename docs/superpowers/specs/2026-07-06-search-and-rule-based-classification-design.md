# 検索強化・ルールベース分類 設計書

作成日: 2026-07-06
ステータス: 承認済み（設計レビュー通過）

## 背景

2026-07-06 の打ち合わせで出た要望を落とし込む。前提となる運用規模と制約:

- **規模**: 1日あたり約1万件のメールを取り込む（年間約365万行）
- **AI利用は全面的に不可**: 個人情報（要員氏名等）を外部APIに渡せない。件名のみでも「◯◯様の件」等が含まれるため不可。ルールベースで実現する
- **あいまい検索は不要**: 完全一致（部分文字列一致）のみでよい。むしろあいまい一致による誤ヒットを排除したい
- **利用者は SES 企業**: メールは大きく「案件（仕事の紹介）」と「要員（人材の提案）」に分かれる。スキルシートは添付だけでなく外部URL（スプレッドシート等）共有の場合もある

## 決定事項（ユーザー確認済み）

1. **案件/要員の判定**は既存カテゴリ（人材関連/案件・プロジェクト/アンケート・調査/営業・受注/その他）をそのまま使う。新フィールドは追加せず、「人材関連＝要員系」「案件・プロジェクト＝案件系」としてルールの精度を上げる
2. **AI分類コードは無効化して残す**。`CLASSIFY_MODE` のデフォルトを `rule` に変更し、AI経路はコード上残置（明示的に `CLASSIFY_MODE=ai` を設定しない限り呼ばれない）
3. **システム構成・料金想定ドキュメント**も今回のスコープに含める

## スコープ外（やらないこと）

- あいまい検索（形態素解析・正規化・類義語）の導入
- AI利用の再有効化
- 数百フォルダの振り分け機能の代替（保存済み検索・自動振り分けは次フェーズ検討）
- Gmail/Outlook 側のフォルダ（ラベル）情報の取り込み

---

## 1. 検索強化

### 1.1 クエリ構文

検索ボックスの入力を以下の構文で解釈する（パーサは TypeScript 実装、`src/lib/search/parse-query.ts` 新設）:

| 入力 | 意味 |
|------|------|
| `Java 大阪` | AND 検索（両方を含む） |
| `-メルマガ` | マイナス検索（含まない） |
| `"上流 工程"` | 引用句（スペースを含む1語として扱う） |

- 区切りは半角/全角スペース両対応
- マイナス記号は `-` と `−`（全角）両対応。単独の `-` は無視
- ILIKE 用のメタ文字 `%` `_` `\` はエスケープしてリテラル扱い（あいまい一致の排除）
- 出力: `{ include: string[], exclude: string[] }`

### 1.2 検索範囲オプション

フィルターUIに「検索範囲」セレクタを追加:

| 値 | 対象カラム |
|----|-----------|
| `all`（デフォルト） | subject, body_text, sender, sender_name + 添付 extracted_text |
| `subject` | subject のみ（署名の住所等による誤ヒット排除が目的） |
| `subject_body` | subject, body_text |
| `sender` | sender, sender_name |

### 1.3 検索の実行基盤（RPC + pg_trgm）

現行の PostgREST クエリビルダー実装には次の問題がある:

- マイナス検索を `not.ilike` で書くと NULL カラムの行が誤って除外される
- 添付マッチを「全 mail_id をアプリに読んでから `id.in.(...)` で渡す」2段階処理で行っており、件数が増えると URL 長・メモリの両面で破綻する
- `ILIKE '%q%'` はインデックスが効かず 365万行ではフルスキャンになる

対応として Postgres 関数 `search_mails()` に検索を集約する:

```sql
create or replace function search_mails(
  p_tenant_id uuid,
  p_include   text[],      -- 含むキーワード（エスケープ済み、%なし）
  p_exclude   text[],      -- 含まないキーワード
  p_scope     text,        -- 'all' | 'subject' | 'subject_body' | 'sender'
  p_category  text default null,
  p_priority  text default null,
  p_status    text default null,
  p_company   text default null,
  p_from      timestamptz default null,
  p_to        timestamptz default null,
  p_limit     int default 50,
  p_offset    int default 0
) returns table (mails の全カラム, total_count bigint)
```

- include 条件: 各キーワードについて `(coalesce(subject,'') ilike '%kw%' or coalesce(body_text,'') ilike ... or exists(select 1 from attachments a where a.mail_id = m.id and a.extracted_text ilike ...))` を AND で連結
- exclude 条件: `not (…同じ式…)`。`coalesce` により NULL 安全
- 総件数は `count(*) over()` ウィンドウで同時取得（2クエリ発行を回避）
- `security definer` にはせず、`service_role` から呼ぶ（既存APIと同じ認可モデル。tenant_id はAPI側で認証済みプロフィールから取得して渡す）

### 1.4 インデックス（マイグレーション 00005）

```sql
create extension if not exists pg_trgm;
create index idx_mails_subject_trgm on mails using gin (subject gin_trgm_ops);
create index idx_mails_body_trgm on mails using gin (body_text gin_trgm_ops);
create index idx_mails_sender_trgm on mails using gin (sender gin_trgm_ops);
create index idx_mails_sender_name_trgm on mails using gin (sender_name gin_trgm_ops);
create index idx_attachments_text_trgm on attachments using gin (extracted_text gin_trgm_ops);
```

pg_trgm は日本語（CJK）でも 2〜3 文字以上のキーワードで有効。1文字検索はインデックスが効かずフルスキャンになるが、許容する（UIで制限しない）。

### 1.5 API / UI 変更

- `GET /api/mails`: `q` を `parse-query` でパースし `supabaseAdmin.rpc("search_mails", ...)` を呼ぶ形に置換。`scope` / `company` クエリパラメータを追加
- `mail-filters.tsx`: 検索範囲セレクタ、会社名セレクタ（§4）、構文ヘルプ（placeholder と小さな説明文で `-除外語` `"引用句"` を案内）を追加
- `dashboard/page.tsx`: 新パラメータの状態管理・URL同期を追加

## 2. ルールベース分類の全面化

### 2.1 デフォルト切替

- `classify-mail.ts`: `const mode = process.env.CLASSIFY_MODE || "ai"` → `|| "rule"`。AI経路のコードは残す
- `attachments/process/route.ts`: `classifySkillsheet`（AI）の呼び出しを、`CLASSIFY_MODE=ai` のときのみ実行。それ以外はルールベース判別（§3）を使う

### 2.2 カテゴリ判定のスコアリング化

現行は「配列順で最初にキーワードヒットしたカテゴリ勝ち」のため、案件メールに「エンジニア」が1回出るだけで人材関連になる等の誤分類がある。以下に変更（`classify-mail.ts` 内を書き換え）:

- カテゴリごとにキーワード辞書を持ち、**件名ヒット2点・本文ヒット1点**で加点、最高得点のカテゴリを採用。0点なら「その他」
- 同点の場合は配列定義順（人材関連 > 案件・プロジェクト > …）で決定
- キーワード拡充（SES実務語彙）:
  - 人材関連（要員系）: 既存 + 【要員】、要員情報、人財、技術者情報、営業支援、弊社社員、弊社要員、BP、パートナー、単価、稼働可能、即日稼働、◯月開始可能
  - 案件・プロジェクト（案件系）: 既存 + 【案件】、案件情報、募集、急募、商流、常駐、リモート可、フルリモート、面談、精算幅
- 本文は先頭 3000 文字のみ判定対象（署名・引用による誤加点の抑制と速度）

### 2.3 再分類バックフィル

ルールは今後も育てるため、既存メールへ再適用する仕組みを用意:

- `POST /api/mails/reclassify`: 認証ユーザーのテナントの mails を received_at 降順にバッチ処理（1リクエスト500件、`cursor` を返して継続呼び出し）。カテゴリ/優先度/タグ/共有URL（§3.3）/会社名（§4）を再計算して update
- 上書き対象は分類系カラムのみ。`status`（未処理/処理中/完了）はユーザー操作の結果なので保持する
- 設定画面に「ルール再適用」ボタンを追加し、background-sync と同様にループ呼び出し＋進捗表示

## 3. スキルシート判別のルールベース化＋外部URL検出

### 3.1 添付ファイルのスキルシート判別（`src/lib/attachments/classify-skillsheet-rule.ts` 新設）

AI を使わず、以下のスコアリングで `is_skillsheet` を判定:

- **ファイル名**（強いシグナル、各3点）: /スキルシート|技術経歴|職務経歴|経歴書|業務経歴|skill ?sheet|resume|CV/i
- **本文マーカー**（各1点）: 氏名、フリガナ、イニシャル、年齢、性別、最寄駅、稼働、参画、経験年数、資格、自己PR、得意分野、対応可能工程、単価、並行、実務経験
- 合計 **3点以上**でスキルシートと判定
- **skills 抽出**: 技術キーワード辞書（言語/FW/クラウド/DB/ツール 約100語、`src/lib/attachments/tech-keywords.ts` に定数化）と extracted_text を照合。単語境界の問題（例: "C" や "Go"）は、1〜2文字の語は前後が英数字でない場合のみマッチとする
- **person_name**: `氏名[:：]?\s*(...)` 等の明示行パターンのみから抽出（確信が持てない推測はしない。取れなければ null）
- **available_from**: 稼働/参画/開始 の近傍（同一行）にある `YYYY年M月` `M月〜` `即日` パターンから抽出。取れなければ null
- 結果は既存と同じ `structured_data` / `person_name` / `skills` / `available_from` カラムに保存（スキーマ変更なし）

判別精度はAIに劣るが、誤判定してもタグ・フィルタの利便性が下がるだけで、検索（extracted_text 全文対象）には影響しない。

### 3.2 スキルシートの検索・表示への反映

- 添付がスキルシート判定されたメールに `スキルシート` タグを付与（既存タグ機構を利用）
- インポート時（parse-email.ts の添付保存ループ内）にテキスト抽出直後に判定を実行する（現行AIフローで使っていた非同期 process ルートへの依存を無くす）

### 3.3 外部URL共有の検出（`src/lib/import/extract-shared-urls.ts` 新設）

スキルシートが外部ストレージ共有で届くケースに対応:

- body_text から URL を抽出し、共有サービスドメインのホワイトリストと照合:
  - Google: docs.google.com/spreadsheets, docs.google.com/document, drive.google.com
  - Microsoft: 1drv.ms, onedrive.live.com, *.sharepoint.com
  - その他: box.com, dropbox.com, gigafile.nu, firestorage.jp, tenpu.me
- マッチした URL を `mails.shared_urls text[]`（マイグレーション 00005 で追加）へ保存し、タグ `外部共有リンク` を付与
- メール詳細画面（dashboard/[id]）に「共有リンク」セクションを追加し、`rel="noopener noreferrer"` `target="_blank"` で表示。ドメイン名を併記して偽装リンクに気づけるようにする（表示はテキストのURLそのまま）

## 4. ドメイン→社名の自動タグ付け

### 4.1 データモデル（マイグレーション 00005）

```sql
create table sender_companies (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid references tenants(id) not null,
  domain text not null,          -- 例: example.co.jp（小文字正規化）
  company_name text not null,    -- 例: 株式会社Example
  created_at timestamptz default now(),
  unique (tenant_id, domain)
);
alter table sender_companies enable row level security;
-- 既存テーブルと同じ tenant_id ベースの RLS（using + with check）

alter table mails add column company_name text;
create index idx_mails_company on mails(company_name);
```

### 4.2 適用タイミング

- **取り込み時**: `classifyAndSave` 内で送信者メールアドレスのドメイン部を小文字化して `sender_companies` を照合し、`mails.company_name` に設定。サブドメインは後方一致で親ドメイン定義にもマッチさせる（`mail.example.co.jp` → `example.co.jp` の定義が適用）
- **既存メール**: §2.3 の再分類バックフィルに含める

### 4.3 UI / API

- `GET/POST/DELETE /api/settings/companies`: 対応表の一覧・追加・削除（テナント単位）
- 設定画面に「会社名マッピング」セクション追加（ドメイン＋会社名の入力フォームと一覧）
- フィルターUIに「会社」セレクタ追加（登録済み company_name の一覧から選択）。検索RPCの `p_company` で完全一致フィルタ

## 5. システム構成・料金想定ドキュメント

`docs/system-architecture-and-cost.md` を新規作成。内容:

- 現行構成図（Next.js on Vercel / Supabase Postgres + Storage + Auth / Gmail・Outlook OAuth / メール転送受信）
- 1日1万件前提の容量試算（本文平均5KB → 約18GB/年、添付は別途、pg_trgm インデックスは対象カラム合計の1〜2倍程度）
- 料金試算: Supabase Pro（$25/月〜、DB容量超過分は従量）、Vercel Pro（$20/月）、AI費ゼロ
- スケール限界と次の一手（パーティショニング、保持期間ポリシー、PGroonga移行の目安）
- テスト用小規模メールアカウント運用の推奨構成

## 実装フェーズ分割

| フェーズ | 内容 | 依存 |
|---------|------|------|
| P1 | マイグレーション 00005（pg_trgm、search_mails、shared_urls、sender_companies、company_name） | なし |
| P2 | クエリパーサ＋検索API置換＋フィルターUI | P1 |
| P3 | 分類ルール改善（スコアリング）＋デフォルト rule 化 | なし |
| P4 | スキルシート・ルール判別＋外部URL検出（取り込みパイプライン組み込み） | P1 |
| P5 | 会社名マッピング（API・設定UI・取り込み適用・フィルタ） | P1 |
| P6 | 再分類バックフィルAPI＋設定UIボタン | P3, P4, P5 |
| P7 | 構成・料金ドキュメント | なし |

## テスト方針

- クエリパーサ、分類スコアリング、スキルシート判別、URL抽出、会社名照合は純関数として切り出し、ユニットテストを書く（テストランナー未導入のため Vitest を devDependencies に追加）
- `search_mails` RPC はローカル Supabase（またはSQLレビュー）で include/exclude/scope/NULL カラムの組み合わせを確認
- 取り込み〜検索のE2Eは既存のアップロード取り込みで手動確認

## リスクと対応

- **pg_trgm の1〜2文字検索**: インデックスが効かずスキャンになる。頻度が低い想定で許容し、遅ければ最小文字数制限を検討
- **body_text トライグラムインデックスの容量**: 本文が大きいためインデックスも大きい。容量試算をドキュメントに明記し、超過時は本文の先頭Nキロバイトのみ対象にする式インデックスへ切替可能
- **ルール判別の誤り**: 分類・判別はあくまで補助情報で、全文検索本体は影響を受けない。再分類バックフィルでルール改善を随時反映できる
