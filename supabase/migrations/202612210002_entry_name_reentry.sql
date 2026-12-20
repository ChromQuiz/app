-- 氏名・カナの入れ直し(2026-12-21)。202612200001(大会の鍵の作り直し)・202612200002(メールアドレスの復元)の続き。
--
-- 古い鍵のまま、またはメールアドレスだけ戻した行の参加者に、マイエントリーで氏名・カナを入れ直してもらう。
--
-- 1. entries.pii_reentered_at: 入れ直した日時。入れ直しが要る行(古い鍵のまま・氏名が空)の encrypted_pii を、
--    氏名入りで書き直したときに、トリガーが入れる(エントリー内容の編集で書き直した場合も同じ)。
--    入れ直した行をもう一度書き直したときは、日時を新しくする。ブラウザから直接は書けない(トリガーが毎回決める)。
-- 2. reenter_entry_names: 入れ直しの保存。呼べるのは service_role だけ(Edge Function reenter-entry-names が、
--    本人のログインと、今の公開鍵で暗号化したことを確かめてから呼ぶ)。
--    キャンセル済みの行には書かない。入れ直しが要る行はいつでも書ける。入れ直し済みの行は、
--    キャンセル待ちの繰り上げを止める日時(waitlist_promotion_period_end)まで書き直せる。
-- 3. list_entry_pii_states に pii_reentered_at を足す(管理画面のバッジ用)。

alter table public.entries
  add column if not exists pii_reentered_at timestamptz;

create or replace function public.stamp_entry_pii_key_version()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    select p.pii_key_version into new.pii_key_version
    from public.projects p
    where p.id = new.project_id;
    new.pii_names_missing := coalesce(current_setting('ciq.pii_names_missing', true), '') = 'true';
    new.pii_reentered_at := null;
  elsif new.encrypted_pii is distinct from old.encrypted_pii then
    select p.pii_key_version into new.pii_key_version
    from public.projects p
    where p.id = new.project_id;
    -- restore_entry_email の中でだけ立つ(トランザクション内だけの設定)
    new.pii_names_missing := coalesce(current_setting('ciq.pii_names_missing', true), '') = 'true';
    if not new.pii_names_missing
      and (old.pii_names_missing
        or coalesce(old.pii_key_version, 0) < coalesce(new.pii_key_version, 0)
        or old.pii_reentered_at is not null) then
      new.pii_reentered_at := now();
    else
      new.pii_reentered_at := old.pii_reentered_at;
    end if;
  else
    new.pii_key_version := old.pii_key_version;
    new.pii_names_missing := old.pii_names_missing;
    new.pii_reentered_at := old.pii_reentered_at;
  end if;
  return new;
end;
$$;

revoke all on function public.stamp_entry_pii_key_version() from public, anon, authenticated;

-- 戻り値: 'ok' / 'not_found' / 'canceled' / 'not_needed'(入れ直しの要らない行) / 'closed'(入れ直し済みで、書き直せる期限を過ぎた)
create or replace function public.reenter_entry_names(
  p_project_id text,
  p_entry_id uuid,
  p_encrypted_pii text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
  v_version integer;
  v_missing boolean;
  v_reentered timestamptz;
  v_project_version integer;
  v_deadline timestamptz;
begin
  if p_project_id is null or p_entry_id is null or coalesce(p_encrypted_pii, '') = '' then
    raise exception 'Forbidden';
  end if;

  select e.status, e.pii_key_version, e.pii_names_missing, e.pii_reentered_at,
         p.pii_key_version, p.waitlist_promotion_period_end
    into v_status, v_version, v_missing, v_reentered, v_project_version, v_deadline
  from public.entries e
  join public.projects p on p.id = e.project_id
  where e.id = p_entry_id
    and e.project_id = p_project_id
  for update of e;

  if not found then
    return 'not_found';
  end if;
  if v_status = 'canceled' then
    return 'canceled';
  end if;
  if not (v_missing or coalesce(v_version, 0) < v_project_version) then
    if v_reentered is null then
      return 'not_needed';
    end if;
    if v_deadline is not null and now() >= v_deadline then
      return 'closed';
    end if;
  end if;

  perform set_config('ciq.pii_names_missing', '', true);
  update public.entries
  set encrypted_pii = p_encrypted_pii
  where id = p_entry_id
    and project_id = p_project_id;

  return 'ok';
end;
$$;

revoke all on function public.reenter_entry_names(text, uuid, text) from public, anon, authenticated;
grant execute on function public.reenter_entry_names(text, uuid, text) to service_role;

drop function if exists public.list_entry_pii_states(text);
create function public.list_entry_pii_states(p_project_id text)
returns table(
  entry_id uuid,
  pii_key_version integer,
  pii_names_missing boolean,
  project_pii_key_version integer,
  pii_reentered_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.has_project_role(p_project_id, array['owner', 'admin']) then
    raise exception 'Forbidden' using errcode = '42501';
  end if;
  return query
    select e.id, e.pii_key_version, e.pii_names_missing, p.pii_key_version, e.pii_reentered_at
    from public.entries e
    join public.projects p on p.id = e.project_id
    where e.project_id = p_project_id;
end;
$$;

revoke all on function public.list_entry_pii_states(text) from public, anon;
grant execute on function public.list_entry_pii_states(text) to authenticated;
