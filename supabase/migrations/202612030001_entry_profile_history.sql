-- エントリーの公開項目（エントリーネーム・所属・学年・意気込み）を、運営が直せるようにする。
-- 元の入力は、消せない変更履歴に必ず残す。
--
-- 背景: 所属を「○○高」の形で頼んでいても「○○高等学校」と書く人がいる。運営がそろえたいが、元の入力は失いたくない。
--
-- 仕組み:
--   1. entry_profile_history … 4 項目のどれかが変わるたびに、変更前と変更後を 1 行ずつ記録する（DB のトリガーで記録するので、
--      運営の修正・参加者自身の編集（edit-entry）・そのほかのどの経路でも、記録を飛ばせない）。
--      書き換え・削除はできない。消えるのは、エントリーそのもの・大会そのものを消したときだけ（外部キーの cascade）。
--      元の入力は「その項目の、いちばん古い記録の変更前の値」（記録が無ければ、今の値がそのまま元の入力）。
--   2. admin_update_entry_profile … 運営（owner / admin）が 4 項目を直す入口。長さ・学年の値を確かめてから書く。
--   3. 画面（authenticated）から entries を直接 update する権限を外す。
--      これまでは RLS（entries_update_admin）と表全体の update 権限で、管理者がブラウザから状態・受付番号・暗号化した個人情報まで
--      何でも書き換えられた（画面のコードは使っていない）。書き込みは、サーバーの関数（security definer）と Edge Function だけにする。
--
-- 個人情報（暗号化列）は記録しない。記録するのは、公開用の一覧にも出ている 4 項目だけ。

-- ---- 1. 変更履歴 ---------------------------------------------------------

create table if not exists public.entry_profile_history (
  id bigint generated always as identity primary key,
  project_id text not null references public.projects(id) on delete cascade,
  entry_id uuid not null references public.entries(id) on delete cascade,
  field text not null check (field in ('entry_name', 'affiliation', 'grade', 'message')),
  old_value text,
  new_value text,
  actor_kind text not null check (actor_kind in ('participant', 'staff', 'system')),
  actor_member_id uuid references public.project_members(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists entry_profile_history_project_idx
  on public.entry_profile_history (project_id, entry_id, created_at);

alter table public.entry_profile_history enable row level security;

drop policy if exists entry_profile_history_select_admin on public.entry_profile_history;
create policy entry_profile_history_select_admin
on public.entry_profile_history for select
using (public.has_project_role(project_id, array['owner', 'admin']));

-- 読むのは管理者だけ（RLS）。書くのはトリガーだけ（関数の所有者の権限）。画面にも service_role にも、書く権限は渡さない。
revoke all on public.entry_profile_history from public, anon, authenticated, service_role;
grant select on public.entry_profile_history to authenticated, service_role;

-- 記録は書き換えられない。削除は、元のエントリーか大会が消えたとき（cascade）だけ通す。
-- 大会を消すと、記録は entries 経由と project_id 経由の 2 本の cascade で消える。どちらが先に動いても止めないよう、両方を見る。
create or replace function public.guard_entry_profile_history()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'entry_profile_history is append-only' using errcode = '42501';
  end if;
  if exists (select 1 from public.entries e where e.id = old.entry_id)
     and exists (select 1 from public.projects p where p.id = old.project_id) then
    raise exception 'entry_profile_history is append-only' using errcode = '42501';
  end if;
  return old;
end;
$$;

drop trigger if exists guard_entry_profile_history on public.entry_profile_history;
create trigger guard_entry_profile_history
  before update or delete on public.entry_profile_history
  for each row execute function public.guard_entry_profile_history();

-- ---- 2. 変更の記録（entries のトリガー）-----------------------------------
-- 誰が変えたか:
--   admin_update_entry_profile が、取引の中だけの設定 ciq.profile_edit_actor = 'staff' と、運営のメンバー ID を置く。
--   設定が無く、service_role の接続なら参加者自身の編集（edit-entry）。それ以外は system。

create or replace function public.record_entry_profile_history()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text := nullif(current_setting('ciq.profile_edit_actor', true), '');
  v_member uuid := nullif(current_setting('ciq.profile_edit_member', true), '')::uuid;
  v_role text := nullif(current_setting('role', true), '');
begin
  if v_actor is distinct from 'staff' then
    v_member := null;
    v_actor := case when v_role = 'service_role' then 'participant' else 'system' end;
  end if;

  insert into public.entry_profile_history (project_id, entry_id, field, old_value, new_value, actor_kind, actor_member_id)
  select new.project_id, new.id, c.field, c.old_value, c.new_value, v_actor, v_member
  from (values
    ('entry_name', old.entry_name, new.entry_name),
    ('affiliation', old.affiliation, new.affiliation),
    ('grade', old.grade, new.grade),
    ('message', old.message, new.message)
  ) as c(field, old_value, new_value)
  where c.old_value is distinct from c.new_value;

  return new;
end;
$$;

revoke all on function public.record_entry_profile_history() from public, anon, authenticated;

drop trigger if exists entries_record_profile_history on public.entries;
create trigger entries_record_profile_history
  after update of entry_name, affiliation, grade, message on public.entries
  for each row execute function public.record_entry_profile_history();

-- ---- 3. 運営が直す入口 ------------------------------------------------------
-- 4 項目すべてを受け取り、変わったものだけが記録される（同じ値なら、トリガーは何も残さない）。
-- 文字数の上限は supabase/functions/_shared/entry_profile.ts の ENTRY_LIMITS と同じ。
-- 受付済み・キャンセル済みでも直せる（成績表などにも所属が出るため）。

create or replace function public.admin_update_entry_profile(
  p_entry_id uuid,
  p_entry_name text,
  p_affiliation text,
  p_grade text,
  p_message text
)
returns table(
  id uuid,
  entry_name text,
  affiliation text,
  grade text,
  message text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entry public.entries%rowtype;
  v_entry_name text := nullif(btrim(coalesce(p_entry_name, '')), '');
  v_affiliation text := nullif(btrim(coalesce(p_affiliation, '')), '');
  v_grade text := nullif(btrim(coalesce(p_grade, '')), '');
  v_message text := nullif(btrim(coalesce(p_message, '')), '');
begin
  select * into v_entry from public.entries e where e.id = p_entry_id;
  if not found or not public.has_project_role(v_entry.project_id, array['owner', 'admin']) then
    -- 別の大会のエントリーがあるかどうかも、管理者でなければ分からないようにする
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if v_entry_name is null then raise exception 'Entry name is required' using errcode = '22023'; end if;
  if v_affiliation is null then raise exception 'Affiliation is required' using errcode = '22023'; end if;
  if v_grade is null then raise exception 'Grade is required' using errcode = '22023'; end if;
  if char_length(v_entry_name) > 20 then raise exception 'Entry name is too long' using errcode = '22001'; end if;
  if char_length(v_affiliation) > 20 then raise exception 'Affiliation is too long' using errcode = '22001'; end if;
  if char_length(v_grade) > 10 then raise exception 'Grade is too long' using errcode = '22001'; end if;
  if char_length(coalesce(v_message, '')) > 100 then raise exception 'Message is too long' using errcode = '22001'; end if;
  -- 学年は、エントリーフォームの選択肢だけ（今の値から変えないときは、昔の値のままでも通す）
  if v_grade is distinct from v_entry.grade
     and v_grade not in ('１年', '２年', '３年', '４年', '５年', '６年', '非公開') then
    raise exception 'Invalid grade' using errcode = '22023';
  end if;

  perform set_config('ciq.profile_edit_actor', 'staff', true);
  perform set_config('ciq.profile_edit_member', coalesce(public.current_member_id(v_entry.project_id)::text, ''), true);

  update public.entries e
     set entry_name = v_entry_name,
         affiliation = v_affiliation,
         grade = v_grade,
         message = v_message,
         updated_at = now()
   where e.id = p_entry_id;

  perform set_config('ciq.profile_edit_actor', '', true);
  perform set_config('ciq.profile_edit_member', '', true);

  return query
    select e.id, e.entry_name, e.affiliation, e.grade, e.message
    from public.entries e
    where e.id = p_entry_id;
end;
$$;

revoke all on function public.admin_update_entry_profile(uuid, text, text, text, text) from public, anon;
grant execute on function public.admin_update_entry_profile(uuid, text, text, text, text) to authenticated;

-- ---- 4. 画面から entries を直接書き換えられないようにする -----------------------
-- 画面のコードは entries を直接 update していない（状態の変更・受付・キャンセル・編集は、すべてサーバーの関数経由）。

revoke update on public.entries from authenticated;
drop policy if exists entries_update_admin on public.entries;
