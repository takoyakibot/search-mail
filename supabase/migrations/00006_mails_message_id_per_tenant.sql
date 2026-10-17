-- message_id の一意制約をテナント単位に変更する
-- SES業界の一斉配信では同一メール（同一 Message-ID）を複数テナントが受信するため、
-- グローバル unique だと後着テナントのメールが保存されない
--
-- ※ アプリ側は upsert の onConflict に "tenant_id,message_id" を指定しているため、
--    このマイグレーションをデプロイ前に適用すること

alter table mails drop constraint if exists mails_message_id_key;
alter table mails add constraint mails_tenant_message_id_key unique (tenant_id, message_id);

-- 複合 unique の索引が tenant_id + message_id の検索を担うため単独索引は不要
drop index if exists idx_mails_message_id;
