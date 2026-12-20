-- 大会の鍵の作り直し(2026-12-20)。
--
-- 背景: 管理画面が、タブに残った別の大会の秘密鍵を確かめずにサーバーへ保存し直していたため、
-- CIQ the 13th の保存済みの秘密鍵が別の大会の鍵で上書きされ、元の鍵が失われた
-- (project-key は 2026-12-20 から、公開鍵と対になっていない鍵を保存も受け渡しもしない)。
-- 元の鍵で暗号化された個人情報は読めないので、新しい鍵の組を作り、入れ直してもらう。
--
-- 1. 鍵の番号: projects.pii_key_version(今の鍵の番号)と entries.pii_key_version(その行の
--    encrypted_pii を暗号化したときの鍵の番号)。番号が違う行は、古い鍵のまま(読めない)と分かる。
--    entries の番号は、encrypted_pii を書いたときにトリガーが大会の今の番号を入れる
--    (各 Edge Function を変えなくても、新しく書いた行は新しい番号になる)。
-- 2. rotate_project_key: 公開鍵の差し替え・番号の繰り上げ・包んだ秘密鍵の保存を、1つの処理で行う。
--    呼べるのは service_role だけ(Edge Function project-key が、所有者であることと、
--    保存済みの鍵が今の公開鍵と対になっていない(読めない状態である)ことを確かめてから呼ぶ)。
-- 3. 番号は、ブラウザ(anon / authenticated)から書き換えられない。

alter table public.projects
  add column if not exists pii_key_version integer not null default 1;

alter table public.entries
  add column if not exists pii_key_version integer;

update public.entries set pii_key_version = 1 where pii_key_version is null;

-- entries: encrypted_pii を書いたときだけ、大会の今の番号を入れる。それ以外の更新では元の番号を保つ。
create or replace function public.stamp_entry_pii_key_version()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' or new.encrypted_pii is distinct from old.encrypted_pii then
    select p.pii_key_version into new.pii_key_version
    from public.projects p
    where p.id = new.project_id;
  else
    new.pii_key_version := old.pii_key_version;
  end if;
  return new;
end;
$$;

revoke all on function public.stamp_entry_pii_key_version() from public, anon, authenticated;

drop trigger if exists entries_stamp_pii_key_version on public.entries;
create trigger entries_stamp_pii_key_version
  before insert or update on public.entries
  for each row execute function public.stamp_entry_pii_key_version();

-- projects: 番号と公開鍵は、ブラウザから変えさせない(変えるのは rotate_project_key だけ)
create or replace function public.guard_project_key_columns()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('anon', 'authenticated') then
    if new.pii_key_version is distinct from old.pii_key_version then
      raise exception '鍵の番号は変えられません。' using errcode = '42501';
    end if;
    if new.rsa_public_key is distinct from old.rsa_public_key then
      raise exception '大会の鍵は、画面から直接は変えられません。' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists projects_guard_project_key_columns on public.projects;
create trigger projects_guard_project_key_columns
  before update on public.projects
  for each row execute function public.guard_project_key_columns();

create or replace function public.rotate_project_key(
  p_project_id text,
  p_public_key jsonb,
  p_encrypted_private_key text,
  p_actor_member_id uuid,
  p_actor_user_id uuid
)
returns table(new_version integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_version integer;
begin
  if p_project_id is null or p_public_key is null or p_encrypted_private_key is null
     or p_actor_member_id is null or p_actor_user_id is null then
    raise exception 'Forbidden';
  end if;

  if not exists (
    select 1 from public.project_members pm
    where pm.id = p_actor_member_id
      and pm.project_id = p_project_id
      and pm.user_id = p_actor_user_id
      and pm.status = 'active'
      and pm.role = 'owner'
  ) then
    raise exception 'Forbidden';
  end if;

  update public.projects p
  set rsa_public_key = p_public_key,
      pii_key_version = p.pii_key_version + 1
  where p.id = p_project_id
  returning p.pii_key_version into v_version;
  if v_version is null then
    raise exception 'Project not found';
  end if;

  insert into public.project_private_keys(project_id, encrypted_private_key, updated_by, updated_at)
  values (p_project_id, p_encrypted_private_key, p_actor_member_id, now())
  on conflict (project_id) do update
    set encrypted_private_key = excluded.encrypted_private_key,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at;

  -- 鍵そのものは残さない。誰が、何番の鍵に作り直したかだけを残す
  insert into public.audit_logs(project_id, actor_user_id, actor_member_id, actor_kind, action, target_table, target_id, after_data)
  values (p_project_id, p_actor_user_id, p_actor_member_id, 'staff', 'project_key_rotated', 'projects', p_project_id,
          jsonb_build_object('pii_key_version', v_version));

  return query select v_version;
end;
$$;

revoke all on function public.rotate_project_key(text, jsonb, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.rotate_project_key(text, jsonb, text, uuid, uuid) to service_role;
