-- メールアドレスの復元(2026-12-20)。202612200001(大会の鍵の作り直し)の続き。
--
-- 古い鍵(失われた鍵)で暗号化された行のメールアドレスを、運営が Brevo の送信記録から戻す。
-- 戻した行は、氏名・カナがまだ空なので、入れ直しが要る(pii_names_missing = true)。
--
-- 1. entries.pii_names_missing: encrypted_pii に氏名・カナが入っていない(メールだけ戻した)行。
--    encrypted_pii を書くとき、restore_entry_email が立てたときだけ true になり、
--    それ以外の書き込み(エントリー・編集・入れ直し)では false に戻る。
-- 2. restore_entry_email: 古い鍵の行(番号が大会より小さい、キャンセル済みでない)だけに書く。
--    呼べるのは service_role だけ(Edge Function restore-entry-emails が、メールアドレスが
--    その行の email_hash_v2 と一致することを確かめてから呼ぶ)。
-- 3. list_entry_pii_states: 運営(所有者・管理者)が、行ごとの鍵の番号と入れ直しの要否を見る。
--    entries の新しい列は、採点者を含むメンバーの SELECT には出さない(列の権限を付けない)。

alter table public.entries
  add column if not exists pii_names_missing boolean not null default false;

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
    -- restore_entry_email の中でだけ立つ(トランザクション内だけの設定)
    new.pii_names_missing := coalesce(current_setting('ciq.pii_names_missing', true), '') = 'true';
  else
    new.pii_key_version := old.pii_key_version;
    new.pii_names_missing := old.pii_names_missing;
  end if;
  return new;
end;
$$;

revoke all on function public.stamp_entry_pii_key_version() from public, anon, authenticated;

create or replace function public.restore_entry_email(
  p_project_id text,
  p_entry_id uuid,
  p_encrypted_pii text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated integer;
begin
  if p_project_id is null or p_entry_id is null or coalesce(p_encrypted_pii, '') = '' then
    raise exception 'Forbidden';
  end if;

  perform set_config('ciq.pii_names_missing', 'true', true);
  update public.entries e
  set encrypted_pii = p_encrypted_pii
  from public.projects p
  where e.id = p_entry_id
    and e.project_id = p_project_id
    and p.id = e.project_id
    and e.status <> 'canceled'
    and coalesce(e.pii_key_version, 0) < p.pii_key_version;
  get diagnostics v_updated = row_count;
  perform set_config('ciq.pii_names_missing', '', true);

  return v_updated = 1;
end;
$$;

revoke all on function public.restore_entry_email(text, uuid, text) from public, anon, authenticated;
grant execute on function public.restore_entry_email(text, uuid, text) to service_role;

create or replace function public.list_entry_pii_states(p_project_id text)
returns table(entry_id uuid, pii_key_version integer, pii_names_missing boolean, project_pii_key_version integer)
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
    select e.id, e.pii_key_version, e.pii_names_missing, p.pii_key_version
    from public.entries e
    join public.projects p on p.id = e.project_id
    where e.project_id = p_project_id;
end;
$$;

revoke all on function public.list_entry_pii_states(text) from public, anon;
grant execute on function public.list_entry_pii_states(text) to authenticated;
