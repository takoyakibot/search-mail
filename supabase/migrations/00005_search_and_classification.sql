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
