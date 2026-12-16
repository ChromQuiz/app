-- 匿名(anon)の表の権限を、公開ページが使うものだけに戻す。
--
-- 背景(2026-12-16 に本番で確認):
--   本番(CIQ-tokyo)では、anon が public のほぼすべての表に SELECT / INSERT / UPDATE / DELETE を持っていた
--   (entries の暗号化列・ハッシュ列、audit_logs、answer_pages、採点の表を含む)。
--   Supabase の既定の権限(postgres が作る表は anon にも付く)のままで、それを外す migration がなかった。
--   RLS はすべての表で有効で、匿名に見える行は 0 行だった(データは漏れていない)が、
--   「表の権限で弾き、RLS でも弾く」二重の守りのうち、表の権限が外れていた。
--   7月の監査(docs/security-migration-status.md)で確かめた状態は、匿名が読めるのは
--   projects / project_members / public_entry_list / public_project_settings だけ(いずれも RLS で行を制限)。
--
-- この変更:
--   1. public のすべての表・シーケンスから、anon の権限を外す(列ごとの権限も外れる)。
--   2. 公開ページが使うものだけを付け直す(これまでの migration と同じ):
--      - public_project_settings: select(202606270010)
--      - public_entry_list: 公開してよい列だけ select(202607260002。entry_id は出さない)
--      - projects / project_members: select(202606270011。RLS で匿名には 0 行)
--   3. これから postgres が作る表・シーケンスにも、anon の権限が自動で付かないようにする。
--      新しい表を匿名に見せるときは、その migration で明示的に grant する。
--
-- 変えないもの: authenticated・service_role の権限、RLS のポリシー、関数の実行権限。
-- 参加者の操作(エントリー・照会・受付など)は Edge Function(service_role)を通るので、影響しない。

revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;

grant select on public.public_project_settings to anon;

grant select (
  project_id,
  entry_number,
  entry_name,
  affiliation,
  grade,
  message,
  is_chubu,
  status,
  checked_in,
  created_at,
  updated_at
) on public.public_entry_list to anon;

grant select on public.projects to anon;
grant select on public.project_members to anon;

alter default privileges for role postgres in schema public revoke all on tables from anon;
alter default privileges for role postgres in schema public revoke all on sequences from anon;

notify pgrst, 'reload schema';
