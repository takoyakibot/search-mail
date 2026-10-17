# 検索強化・ルールベース分類 フォローアップ事項

作成日: 2026-07-07
対象ブランチ: `feature/search-and-rule-classification`（d819c3c..2ead4f5）
最終レビュー判定: **With fixes → 修正済み（2ead4f5）**。以下は次回以降に回した残項目と、実装中に行った判断の記録。

## 実装中に行った判断（要確認・異論があれば戻せます）

| # | 判断 | 根拠 |
|---|------|------|
| A | 優先度・要対応・タグ判定も本文**先頭3000文字**に限定（旧実装は全文） | 設計書 §2.2 の意図的仕様。引用履歴中の「至急」等による誤検知抑制。最終レビュアーも同意。戻す場合は `classify-mail.ts` の `originalText` を全文に変更（1行） |
| B | API のエラー文字列（"Unauthorized" 等）は英語のまま | 既存 API 群と同一規約。画面表示は各ページの日本語メッセージが担う |
| C | 再分類（ルール再適用）は `body_summary` を**更新しない** | 設計書 §2.3 の再計算対象に含まれず、旧 AI 運用で保存された要約を破壊しないため（最終レビュー Important 指摘に基づく修正） |

## マージ前の運用作業（コードではなく手順）

- [ ] **マイグレーション 00005 の適用**: Supabase ダッシュボードの SQL Editor または CLI で `supabase/migrations/00005_search_and_classification.sql` を適用（00004 が未適用ならそれも先に）。※将来、大規模データ到達後に同型のインデックスを追加する場合は `CREATE INDEX CONCURRENTLY`（トランザクション外）を使うこと
- [ ] **search_mails RPC のスモーク確認**: include/exclude/scope/NULLカラムの組み合わせを SQL Editor で数パターン実行（動的SQLのため自動テスト対象外）
- [ ] 適用後、設定画面の「全メールに再適用」を1回実行して既存メールに新ルールを反映

## フォローアップ（優先度順）

### 中
1. ✅ 2026-10-17 対応（マイグレーション 00006・取り込み処理の重複判定をテナント単位に）。**`mails.message_id` がグローバル unique**（00001 由来・既存問題）: 複数テナントが同一メール（SES業界の一斉配信）を受信すると後着テナントに保存されない。`unique(tenant_id, message_id)` への変更を検討
2. ✅ 2026-10-17 対応（`loadImportContext` でバッチごとに1回取得）。**取り込み時の `sender_companies` 取得が1通ごと**（`parse-email.ts`）: バッチ単位で1回取得して渡すか短TTLキャッシュに（1日1万通で無駄クエリ1万回）
3. ✅ 2026-10-17 対応。**再分類APIが失敗件数を返さない**: `failed` を返して設定画面で表示（現状は一部失敗でも「完了（n件）」）

### 低（品質・UX の小改善）
4. パーサ: 引用符が非空白に隣接（`Java"上尾"`）・未閉じ引用符で内容が黙って落ちる → ヘルプ文言改善と合わせて対応
5. 検索範囲セレクタに可視ラベルがない（aria-label のみ）。ヘルプ文言に範囲の説明もない
6. `extract-shared-urls`: 20件上限のテストなし／全角カーリー引用符（“…”）内のURLが落ちる／重複除去が大文字小文字区別
7. companies API: ドメイン形式 regex が緩い（`a..jp` 通過）／`request.json()` の try/catch なし（不正JSONで500）
8. 設定画面: 会社「追加」ボタンに in-flight ガードなし（連打で二重POST、upsert のため実害なし）／会社一覧の初期ロード失敗が無表示
9. dashboard: 会社一覧の `as string[]` キャスト／会社取得 effect に 401 リダイレクトなし
10. `parse-email.ts`: `storage.upload` の失敗を未チェック（既存挙動の踏襲。孤児 attachments 行が残り得る）
11. `classify-mail.ts`: `originalText` の変数名が実態（3000字truncate後）とずれ
12. attachments/process ルート: `skills` の空配列保存（他経路は null）と、reclassify が `ai_raw_response` を更新しない不整合
13. 会社名マッピング変更後は「再適用」実行が必要な旨を設定画面に一言追記
14. repo 全体の既存 lint エラー（dashboard/page.tsx の set-state-in-effect 3件ほか、本ブランチ以前から存在）の解消

## 2026-10-17 追記

- **転送受信（`/api/mail/receive`）が PR #4 の機能を通っていなかった**: 会社名・共有URL・スキルシートのタグ付け、メルマガ除外が転送経路だけ未適用だった。`classifyAndSave` を通すよう修正（添付も取り込み時に同期処理）
- **マイグレーション 00006 は新コードのデプロイ前に適用すること**: upsert の `onConflict: "tenant_id,message_id"` が複合 unique 制約を前提にしているため、未適用だと保存が失敗する
- `package-lock.json` が package.json とずれて `npm ci` が失敗していた → `npm install` で再生成
- 転送受信は SendGrid Inbound Parse 形式のまま。無料プラン廃止に伴い、Cloudflare Email Routing + Email Workers への切り替えを検討

## 環境メモ

- この開発環境には `.env.local` がなく `npm run build` は `/api/auth/register` のページデータ収集（Supabase クライアントのモジュール初期化）で失敗する。**ブランチ起因ではない**（tsc / vitest / eslint はパス）。環境変数のある環境でビルド確認を推奨
