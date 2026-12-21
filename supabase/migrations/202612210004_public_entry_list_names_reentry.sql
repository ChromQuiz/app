-- エントリーリスト(公開)に、氏名・フリガナの再入力の状態を出す。
--
-- public_entry_list.names_reentry:
--   'waiting' … 再入力が要る(氏名・フリガナがない、または古い大会の鍵で暗号化した行)
--   'done'    … 再入力が済んだ
--   null      … どちらでもない(今回の件より後のエントリーなど)・キャンセル済み
-- 判定は管理画面(js/email_restore.js nameReentryStatus)と my-entry(_shared/name_reentry.ts)と同じ。
-- 値は状態だけで、氏名・フリガナそのものは入れない。

alter table public.public_entry_list
  add column if not exists names_reentry text
  check (names_reentry is null or names_reentry in ('waiting', 'done'));

create or replace function public.entry_names_reentry_status(
  p_status text,
  p_names_missing boolean,
  p_entry_key_version integer,
  p_project_key_version integer,
  p_reentered_at timestamptz
) returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_status = 'canceled' then null
    when coalesce(p_names_missing, false)
      or coalesce(p_entry_key_version, 0) < coalesce(p_project_key_version, 1) then 'waiting'
    when p_reentered_at is not null then 'done'
    else null
  end
$$;

revoke all on function public.entry_names_reentry_status(text, boolean, integer, integer, timestamptz) from public, anon, authenticated;

create or replace function public.sync_public_entry_list()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_project_key_version integer;
begin
  if tg_op = 'DELETE' then
    delete from public.public_entry_list where entry_id = old.id;
    return old;
  end if;

  select p.pii_key_version into v_project_key_version
  from public.projects p
  where p.id = new.project_id;

  insert into public.public_entry_list (
    project_id,
    entry_id,
    entry_number,
    entry_name,
    affiliation,
    grade,
    message,
    is_chubu,
    status,
    checked_in,
    names_reentry,
    created_at,
    updated_at
  )
  values (
    new.project_id,
    new.id,
    new.entry_number,
    new.entry_name,
    new.affiliation,
    new.grade,
    new.message,
    new.is_chubu,
    new.status,
    new.checked_in,
    public.entry_names_reentry_status(new.status, new.pii_names_missing, new.pii_key_version, v_project_key_version, new.pii_reentered_at),
    new.created_at,
    now()
  )
  on conflict (entry_id) do update
    set entry_number = excluded.entry_number,
        entry_name = excluded.entry_name,
        affiliation = excluded.affiliation,
        grade = excluded.grade,
        message = excluded.message,
        is_chubu = excluded.is_chubu,
        status = excluded.status,
        checked_in = excluded.checked_in,
        names_reentry = excluded.names_reentry,
        updated_at = now();

  return new;
end;
$function$;

-- 大会の鍵を作り直すと、その大会の全員が「再入力待ち」になりうるので、公開用の一覧も合わせる。
create or replace function public.sync_public_entry_list_names_reentry()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  update public.public_entry_list l
  set names_reentry = public.entry_names_reentry_status(e.status, e.pii_names_missing, e.pii_key_version, new.pii_key_version, e.pii_reentered_at),
      updated_at = now()
  from public.entries e
  where e.id = l.entry_id
    and e.project_id = new.id
    and l.names_reentry is distinct from public.entry_names_reentry_status(e.status, e.pii_names_missing, e.pii_key_version, new.pii_key_version, e.pii_reentered_at);
  return new;
end;
$function$;

revoke all on function public.sync_public_entry_list_names_reentry() from public, anon, authenticated;

drop trigger if exists projects_sync_public_entry_list_names_reentry on public.projects;
create trigger projects_sync_public_entry_list_names_reentry
  after update of pii_key_version on public.projects
  for each row
  when (old.pii_key_version is distinct from new.pii_key_version)
  execute function public.sync_public_entry_list_names_reentry();

-- 今ある行を埋める。
update public.public_entry_list l
set names_reentry = public.entry_names_reentry_status(e.status, e.pii_names_missing, e.pii_key_version, p.pii_key_version, e.pii_reentered_at)
from public.entries e
join public.projects p on p.id = e.project_id
where e.id = l.entry_id;

grant select (names_reentry) on public.public_entry_list to anon, authenticated;
