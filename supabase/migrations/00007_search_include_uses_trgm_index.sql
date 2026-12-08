-- キーワード（含む）の条件をトライグラムインデックスが使える形にする
-- 00005 の形（coalesce(列,'') ilike ... を OR exists でつなぐ）は
-- インデックスが使えず全件を1行ずつ照合していた。
-- 列ごとに ilike でヒットした id を union し、その中から絞り込む。
-- NULL 列は ilike が NULL になり union に入らないので、coalesce と同じ結果になる。
-- 除外（-語）は絞り込んだ後の行に対する判定なので 00005 のまま。
-- 3文字未満の語（日本語2文字など）はトライグラムでは引けないため従来並みの速さ。
create or replace function _search_include_sql(p_kw text, p_scope text)
returns text
language sql
immutable
as $$
  select 'm.id in (' || concat_ws(' union ',
    case when p_scope in ('all', 'subject', 'subject_body')
      then format('select id from mails where tenant_id = $1 and subject ilike %L', '%' || p_kw || '%') end,
    case when p_scope in ('all', 'subject_body')
      then format('select id from mails where tenant_id = $1 and body_text ilike %L', '%' || p_kw || '%') end,
    case when p_scope in ('all', 'sender')
      then format('select id from mails where tenant_id = $1 and sender ilike %L', '%' || p_kw || '%') end,
    case when p_scope in ('all', 'sender')
      then format('select id from mails where tenant_id = $1 and sender_name ilike %L', '%' || p_kw || '%') end,
    case when p_scope = 'all'
      then format('select mail_id from attachments where extracted_text ilike %L', '%' || p_kw || '%') end
  ) || ')'
$$;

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
    v_sql := v_sql || ' and ' || _search_include_sql(kw, p_scope);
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
