-- db_behavior.sql — 本番と同じデータベースの関数・権限を、本物の定義で動かして確かめる。
--
-- 安全性: 全体が 1 つの取引で、最後に必ず rollback する。何も残らない（監査ログ・連番を除く。連番は進むことがある）。
--   途中でエラーになっても、接続が閉じて自動的に巻き戻る。
-- 実行: npx supabase db query --linked --project-ref <ref> -f supabase/tests/db_behavior.sql
--   最後の SELECT が、確認ごとの ok / ng を返す。ng が 1 件でもあれば、結果の detail を見る。
-- 仕組み: auth.users にテスト用のユーザーを入れ、request.jwt.claims と role を切り替えて、
--   「その人としてログインした状態」を再現する（RLS・列の権限・関数の権限を本物で確かめられる）。
-- 注意: 本番のデータには触れない（テスト用の大会 zz-t だけを作る）。auth.users には @example.invalid を入れ、巻き戻す。

begin;

create temp table tr (name text, ok boolean, detail text);
grant all on tr to public;

-- 確認 1 件を記録する
create function pg_temp.chk(p_name text, p_ok boolean, p_detail text default '') returns void language plpgsql as $$
begin
  insert into tr(name, ok, detail) values (p_name, coalesce(p_ok, false), coalesce(p_detail, ''));
end $$;
grant execute on function pg_temp.chk(text, boolean, text) to public;

-- SQL を実行して、例外のメッセージ（なければ 'OK'）を返す
create function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'OK';
exception when others then
  return sqlerrm;
end $$;
grant execute on function pg_temp.err(text) to public;


-- DML を実行して、変わった行数を返す。権限がなくて拒否されたら -1
create function pg_temp.affected(p_sql text) returns integer language plpgsql as $$
declare n integer;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return n;
exception when others then
  return -1;
end $$;
grant execute on function pg_temp.affected(text) to public;

-- その人としてログインした状態にする（reset role で戻す）
-- Google でログインし、メールが確認済みの人(本番の Google ログインと同じ中身の claims)
create function pg_temp.as_user(p_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object(
    'sub', p_id, 'role', 'authenticated',
    'email', (select email from auth.users where id = p_id),
    'app_metadata', json_build_object('provider', 'google'),
    'user_metadata', json_build_object('email_verified', 'true'))::text, true);
  perform set_config('role', 'authenticated', true);
end $$;
grant execute on function pg_temp.as_user(uuid) to public;

-- Google 以外・メール未確認など、claims の中身を変えて入る(大会を作れる人の判定を確かめる用)
create function pg_temp.as_user_claims(p_id uuid, p_provider text, p_verified text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object(
    'sub', p_id, 'role', 'authenticated',
    'email', (select email from auth.users where id = p_id),
    'app_metadata', json_build_object('provider', p_provider),
    'user_metadata', json_build_object('email_verified', p_verified))::text, true);
  perform set_config('role', 'authenticated', true);
end $$;
grant execute on function pg_temp.as_user_claims(uuid, text, text) to public;

create function pg_temp.as_anon() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'anon', true);
end $$;
grant execute on function pg_temp.as_anon() to public;

-- ユーザー
-- 所有者 O / 管理者 A / 採点者 S1, S2, S3 / 外された人 R / 大会に関係のない人 X
insert into auth.users (id, email, aud, role) values
  ('a0000000-0000-4000-8000-000000000001', 'o@example.invalid', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-000000000002', 'a@example.invalid', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-000000000003', 's1@example.invalid', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-000000000004', 's2@example.invalid', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-000000000005', 's3@example.invalid', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-000000000006', 'r@example.invalid', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-000000000007', 'x@example.invalid', 'authenticated', 'authenticated');

-- ===== DB-11 create_project_with_owner =====
-- 大会を作れるのは、project_creators に載っている人だけ(この取引の中だけで、O を載せる)
insert into public.project_creators(email, note) values ('o@example.invalid', 'テスト');

select pg_temp.as_user('a0000000-0000-4000-8000-000000000007');  -- 載っていない人 X
select pg_temp.chk('DB-11 許可されていない人は、大会を作れない',
  pg_temp.err($$select public.create_project_with_owner('zz-x', 'x', '{"kty":"RSA"}'::jsonb, 'enc', 'X')$$) like '%作成できません%',
  pg_temp.err($$select public.create_project_with_owner('zz-x', 'x', '{"kty":"RSA"}'::jsonb, 'enc', 'X')$$));
select pg_temp.chk('DB-11 …can_create_project も false', public.can_create_project() = false);
select pg_temp.chk('DB-11 …projects に直接行を足すこともできない',
  pg_temp.err($$insert into public.projects(id, name, rsa_public_key, rsa_private_key_encrypted, created_by) values ('zz-x2', 'x', '{}'::jsonb, 'enc', 'a0000000-0000-4000-8000-000000000007')$$) <> 'OK',
  pg_temp.err($$insert into public.projects(id, name, rsa_public_key, rsa_private_key_encrypted, created_by) values ('zz-x2', 'x', '{}'::jsonb, 'enc', 'a0000000-0000-4000-8000-000000000007')$$));
select pg_temp.chk('DB-11 …許可の一覧は、読めない・書けない',
  pg_temp.err($$select * from public.project_creators$$) <> 'OK'
  and pg_temp.err($$insert into public.project_creators(email) values ('x@example.invalid')$$) <> 'OK');
reset role;

select pg_temp.as_user_claims('a0000000-0000-4000-8000-000000000001', 'email', 'true');  -- 載っているメールだが、Google ではない
select pg_temp.chk('DB-11 載っているメールでも、Google 以外のログインは作れない', public.can_create_project() = false);
reset role;
select pg_temp.as_user_claims('a0000000-0000-4000-8000-000000000001', 'google', 'false');  -- Google だが、メールが未確認
select pg_temp.chk('DB-11 載っているメールでも、メールが未確認なら作れない', public.can_create_project() = false);
reset role;
select pg_temp.as_anon();
select pg_temp.chk('DB-11 未ログインは can_create_project を呼べない', pg_temp.err($$select public.can_create_project()$$) <> 'OK');
reset role;

select pg_temp.as_user('a0000000-0000-4000-8000-000000000001');
select pg_temp.chk('DB-11 許可された人は、can_create_project が true', public.can_create_project() = true);
select public.create_project_with_owner('zz-t', 'ZZ Test', '{"kty":"RSA"}'::jsonb, 'enc', 'Owner');
select pg_temp.chk('DB-11 大会を作ると、所有者が登録される',
  (select count(*) from public.project_members where project_id = 'zz-t' and role = 'owner' and user_id = 'a0000000-0000-4000-8000-000000000001' and status = 'active') = 1);
select pg_temp.chk('DB-11 同じ ID の大会は作れない（重複は例外）',
  pg_temp.err($$select public.create_project_with_owner('zz-t', 'ZZ Test 2', '{"kty":"RSA"}'::jsonb, 'enc', 'Owner')$$) <> 'OK',
  pg_temp.err($$select public.create_project_with_owner('zz-t', 'ZZ Test 2', '{"kty":"RSA"}'::jsonb, 'enc', 'Owner')$$));
select pg_temp.chk('DB-11 不正な大会 ID（大文字・短い）は作れない',
  pg_temp.err($$select public.create_project_with_owner('ZZ', 'x', '{}'::jsonb, 'enc', 'o')$$) <> 'OK');
reset role;

select pg_temp.as_anon();
select pg_temp.chk('DB-11 未ログインでは大会を作れない',
  pg_temp.err($$select public.create_project_with_owner('zz-anon', 'x', '{}'::jsonb, 'enc', 'o')$$) <> 'OK',
  pg_temp.err($$select public.create_project_with_owner('zz-anon', 'x', '{}'::jsonb, 'enc', 'o')$$));
reset role;

-- メンバー（ここは裏で入れる。実際の入り方は招待リンク: DB-13）
insert into public.project_members (project_id, user_id, role, display_name, status) values
  ('zz-t', 'a0000000-0000-4000-8000-000000000002', 'admin', 'Admin', 'active'),
  ('zz-t', 'a0000000-0000-4000-8000-000000000003', 'scorer', 'S1', 'active'),
  ('zz-t', 'a0000000-0000-4000-8000-000000000004', 'scorer', 'S2', 'active'),
  ('zz-t', 'a0000000-0000-4000-8000-000000000005', 'scorer', 'S3', 'active'),
  ('zz-t', 'a0000000-0000-4000-8000-000000000006', 'scorer', 'Removed', 'removed');

-- ===== DB-12 メンバーの権限の変更 =====
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者として
select pg_temp.chk('DB-12 管理者は、採点者を管理者にできる',
  pg_temp.err($$select public.update_project_member_role((select id from public.project_members where project_id='zz-t' and display_name='S3'), 'admin')$$) = 'OK');
select pg_temp.chk('DB-12 …そして採点者に戻せる',
  pg_temp.err($$select public.update_project_member_role((select id from public.project_members where project_id='zz-t' and display_name='S3'), 'scorer')$$) = 'OK');
select pg_temp.chk('DB-12 所有者の権限は変えられない',
  pg_temp.err($$select public.update_project_member_role((select id from public.project_members where project_id='zz-t' and role='owner'), 'scorer')$$) <> 'OK');
select pg_temp.chk('DB-12 自分自身の権限は変えられない',
  pg_temp.err($$select public.update_project_member_role((select id from public.project_members where project_id='zz-t' and display_name='Admin'), 'scorer')$$) <> 'OK');
select pg_temp.chk('DB-12 所有者は外せない',
  pg_temp.err($$select public.remove_project_member((select id from public.project_members where project_id='zz-t' and role='owner'))$$) <> 'OK');
-- （関数の結果を、同じ文の中の副問い合わせでは読めないので、文を分ける）
select pg_temp.chk('DB-12 採点者を外せる', pg_temp.err($$select public.remove_project_member((select id from public.project_members where project_id='zz-t' and display_name='S3'))$$) = 'OK');
select pg_temp.chk('DB-12 …外すと状態が removed になる', (select status from public.project_members where project_id='zz-t' and display_name='S3') = 'removed');
select pg_temp.chk('DB-12 …復帰できる', pg_temp.err($$select public.restore_project_member((select id from public.project_members where project_id='zz-t' and display_name='S3'))$$) = 'OK');
select pg_temp.chk('DB-12 …復帰すると active に戻る', (select status from public.project_members where project_id='zz-t' and display_name='S3') = 'active');
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- 採点者として
select pg_temp.chk('DB-12 採点者は、権限を変えたり外したりできない',
  pg_temp.err($$select public.update_project_member_role((select id from public.project_members where project_id='zz-t' and display_name='S2'), 'admin')$$) <> 'OK'
  and pg_temp.err($$select public.remove_project_member((select id from public.project_members where project_id='zz-t' and display_name='S2'))$$) <> 'OK');
reset role;

-- ===== 大会の設定（以降の確認の前提）=====
update public.projects set entry_open = true, period_start = now() - interval '1 hour', period_end = null,
  max_entries = 2, question_count = 3, required_scorers = 2 where id = 'zz-t';

-- ===== DB-01 create_entry_atomic / DB-02 recompute_entry_statuses =====
-- E1・E2: 中部以外、E3: 中部（開始24時間以内なので優先される）
create function pg_temp.mk(p_name text, p_chubu boolean) returns uuid language plpgsql as $$
declare r record;
begin
  select * into r from public.create_entry_atomic('zz-t', 'pii-' || p_name, null, null, p_name, '学校' || p_name, '２年', 'msg', 'inq', p_chubu,
    md5('mail-' || p_name) || md5('mail2-' || p_name), md5('pw-' || p_name) || md5('pw2-' || p_name));
  return r.id;
end $$;
select pg_temp.mk('E1', false);
select pg_temp.mk('E2', false);
select pg_temp.mk('E3', true);
select pg_temp.chk('DB-01 受付番号は 1, 2, 3 と連番',
  (select string_agg(entry_number::text, ',' order by entry_number) from public.entries where project_id='zz-t') = '1,2,3',
  (select string_agg(entry_number::text, ',' order by entry_number) from public.entries where project_id='zz-t'));
select pg_temp.chk('DB-02 定員2。開始24時間以内は中部が優先され、中部以外の後ろのE2が押し出される（E1=登録済み, E2=キャンセル待ち, E3=登録済み）',
  (select string_agg(entry_name || ':' || status, ',' order by entry_number) from public.entries where project_id='zz-t') = 'E1:registered,E2:waitlist,E3:registered',
  (select string_agg(entry_name || ':' || status, ',' order by entry_number) from public.entries where project_id='zz-t'));
select pg_temp.chk('DB-01 同じメールの二重登録は断られる（キャンセル以外で一意）',
  pg_temp.err($$select public.create_entry_atomic('zz-t','p',null,null,'dup','a','b','m','i',false, md5('mail-E1') || md5('mail2-E1'), 'x')$$) <> 'OK');
update public.projects set entry_open = false where id = 'zz-t';
select pg_temp.chk('DB-01 受付停止中は登録できない', pg_temp.err($$select pg_temp.mk('Z1', false)$$) like '%Entry is closed%', pg_temp.err($$select pg_temp.mk('Z1', false)$$));
update public.projects set entry_open = true, period_start = now() + interval '1 day' where id = 'zz-t';
select pg_temp.chk('DB-01 開始前は登録できない', pg_temp.err($$select pg_temp.mk('Z2', false)$$) like '%has not started%');
update public.projects set period_start = now() - interval '2 days', period_end = now() - interval '1 day' where id = 'zz-t';
select pg_temp.chk('DB-01 終了後は登録できない', pg_temp.err($$select pg_temp.mk('Z3', false)$$) like '%has ended%');
update public.projects set period_start = now() - interval '1 hour', period_end = null where id = 'zz-t';
select pg_temp.chk('DB-01 登録に失敗しても、受付番号は進まない（失敗した登録で番号が飛ばない）',
  (select last_entry_number from public.projects where id='zz-t') = 3);

-- ===== DB-04 cancel_entry_by_id_atomic =====
create temp table cancel_result as
  select * from public.cancel_entry_by_id_atomic('zz-t', (select id from public.entries where project_id='zz-t' and entry_name='E1'));
select pg_temp.chk('DB-04 キャンセルすると、キャンセル待ちの先頭（E2）が繰り上がる。通知の状態は pending',
  (select promoted_entry_number from cancel_result) = 2
  and (select status from public.entries where project_id='zz-t' and entry_name='E2') = 'registered'
  and (select waitlist_promotion_notice from public.entries where project_id='zz-t' and entry_name='E2') = 'pending',
  (select row_to_json(c)::text from cancel_result c));
select pg_temp.chk('DB-04 キャンセルした人の状態は canceled',
  (select status from public.entries where project_id='zz-t' and entry_name='E1') = 'canceled');
update public.entries set checked_in = true where project_id='zz-t' and entry_name='E3';
select pg_temp.chk('DB-04 当日受付済みはキャンセルできない',
  pg_temp.err($$select public.cancel_entry_by_id_atomic('zz-t', (select id from public.entries where project_id='zz-t' and entry_name='E3'))$$) like '%Checked-in%',
  pg_temp.err($$select public.cancel_entry_by_id_atomic('zz-t', (select id from public.entries where project_id='zz-t' and entry_name='E3'))$$));
select pg_temp.chk('DB-04 別の大会の ID では、キャンセルできない',
  pg_temp.err($$select public.cancel_entry_by_id_atomic('zz-other', (select id from public.entries where project_id='zz-t' and entry_name='E2'))$$) <> 'OK');

-- ===== DB-03 設定の更新で再計算 =====
select pg_temp.mk('E4', false);   -- 定員2（E2, E3）が埋まっているので、キャンセル待ち
select pg_temp.chk('DB-03 定員いっぱいのとき、新しい人はキャンセル待ち',
  (select status from public.entries where project_id='zz-t' and entry_name='E4') = 'waitlist');
update public.projects set max_entries = 3 where id = 'zz-t';
select pg_temp.chk('DB-03 定員を増やすと、キャンセル待ちが繰り上がり、通知は pending',
  (select status from public.entries where project_id='zz-t' and entry_name='E4') = 'registered'
  and (select waitlist_promotion_notice from public.entries where project_id='zz-t' and entry_name='E4') = 'pending');
update public.projects set max_entries = 2 where id = 'zz-t';
select pg_temp.chk('DB-03 定員を減らしても、当日受付済みの人は登録済みのまま（それ以外が後ろから押し出される）',
  (select status from public.entries where project_id='zz-t' and entry_name='E3') = 'registered'
  and (select count(*) from public.entries where project_id='zz-t' and status in ('registered','late') ) = 2,
  (select string_agg(entry_name || ':' || status || ':' || checked_in::text, ',' order by entry_number) from public.entries where project_id='zz-t'));
update public.projects set max_entries = 5 where id = 'zz-t';

-- ===== DB-05 公開用の表（個人情報を含まない）=====
select pg_temp.chk('DB-05 public_entry_list の列に、個人情報・ハッシュが含まれない',
  not exists (select 1 from information_schema.columns where table_name='public_entry_list' and column_name ~* '(pii|hash|email|password|inquiry)'),
  (select string_agg(column_name, ',') from information_schema.columns where table_name='public_entry_list'));
select pg_temp.chk('DB-05 エントリーが公開用の表に同期される（キャンセルを含む）',
  (select count(*) from public.public_entry_list where project_id='zz-t') = (select count(*) from public.entries where project_id='zz-t'),
  (select count(*) from public.public_entry_list where project_id='zz-t')::text || ' / ' || (select count(*) from public.entries where project_id='zz-t')::text);
select pg_temp.chk('DB-05 公開用の設定に、鍵の保管・招待の情報がなく、公開鍵は同期される',
  exists (select 1 from public.public_project_settings where project_id='zz-t')
  and not exists (select 1 from information_schema.columns where table_name='public_project_settings' and column_name ~* '(private|hash|invite)'));

-- ===== DB-18 匿名のアクセス =====
select pg_temp.as_anon();
select pg_temp.chk('DB-18 匿名で、公開用の一覧は読める（許可した列）', pg_temp.err($$select entry_number, entry_name, status from public.public_entry_list where project_id='zz-t'$$) = 'OK');
select pg_temp.chk('DB-18 匿名で、公開用の一覧の entry_id は読めない', pg_temp.err($$select entry_id from public.public_entry_list limit 1$$) <> 'OK');
select pg_temp.chk('DB-18 匿名で、entries の暗号化列・ハッシュ列・メンバー・招待・鍵・監査ログは読めない',
  pg_temp.err($$select encrypted_pii from public.entries limit 1$$) <> 'OK'
  and pg_temp.err($$select email_hash_v2 from public.entries limit 1$$) <> 'OK'
  and pg_temp.err($$select disclosure_password_hash_v2 from public.entries limit 1$$) <> 'OK'
  and pg_temp.err($$select * from public.project_private_keys limit 1$$) <> 'OK'
  and pg_temp.err($$select token_hash from public.project_invites limit 1$$) <> 'OK'
  and pg_temp.err($$select * from public.audit_logs limit 1$$) <> 'OK'
  and (select count(*) from public.project_members) = 0);
select pg_temp.chk('DB-18 匿名で、entries に書けない・関数も呼べない',
  pg_temp.err($$update public.entries set status='registered'$$) <> 'OK'
  and pg_temp.err($$select public.set_score_vote('zz-t', 1, gen_random_uuid(), 'correct')$$) <> 'OK'
  and pg_temp.err($$select public.rate_limit_hit('x', 'y', 60, 5, null)$$) <> 'OK'
  and pg_temp.err($$select public.log_service_event('zz-t', 'x', null, 'staff', null, null, null, null)$$) <> 'OK');
reset role;

-- ===== DB-15 list_entries_for_admin =====
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');
select pg_temp.chk('DB-15 管理者は、キャンセル済み・キャンセル待ちを含め、全員を取得できる',
  (select count(*) from public.list_entries_for_admin('zz-t')) = 4
  and (select count(*) from public.list_entries_for_admin('zz-t') where status = 'canceled') = 1,
  (select count(*) from public.list_entries_for_admin('zz-t'))::text);
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');
select pg_temp.chk('DB-15 採点者は取得できない', pg_temp.err($$select * from public.list_entries_for_admin('zz-t')$$) <> 'OK');
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000007');
select pg_temp.chk('DB-15 大会に関係のない人は取得できない', pg_temp.err($$select * from public.list_entries_for_admin('zz-t')$$) <> 'OK');
reset role;

-- ===================================================================
-- ここから採点・招待・リセット・権限
-- E2・E3 は当日受付済み、E4 は未受付(エントリーは有効)。答案ページを 3 人分入れる。
-- 採点は受付の前でもする。順位・出力に入るのは受付済みの人だけ。
-- ===================================================================
insert into auth.users (id, email, aud, role) values
  ('a0000000-0000-4000-8000-000000000008', 'y@example.invalid', 'authenticated', 'authenticated');
update public.entries set checked_in = true where project_id='zz-t' and entry_name in ('E2', 'E3');
insert into public.answer_pages (project_id, entry_id, storage_path, cells)
select 'zz-t', id, 'zz-t/' || entry_number || '/page.webp', '{"pageWidth": 800, "regions": {"q1": {"x":0}, "q2": {"x":0}, "q3": {"x":0}}}'::jsonb
from public.entries where project_id='zz-t' and status <> 'canceled';
insert into public.model_answers (project_id, question_number, answer, alt_answers) values ('zz-t', 1, '東京', array['とうきょう', 'Tokyo']);

create function pg_temp.eid(p_name text) returns uuid language sql as $$ select id from public.entries where project_id='zz-t' and entry_name = p_name $$;
-- メンバーの id は、採点者としてログインしていると他の人の行が見えない（RLS）ので、あらかじめ控えておく
create temp table mids as select display_name, id from public.project_members where project_id='zz-t';
grant select on mids to public;
create function pg_temp.mid(p_name text) returns uuid language sql as $$ select id from mids where display_name = p_name $$;

-- ===== DB-06 join_question_scorer =====
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- S1
select pg_temp.chk('DB-06 採点者は問題の枠に入れる', pg_temp.err($$select * from public.join_question_scorer('zz-t', 1)$$) = 'OK');
select pg_temp.chk('DB-06 すでに入っている人は、何度でも入れる（枠は増えない）', pg_temp.err($$select * from public.join_question_scorer('zz-t', 1)$$) = 'OK');
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000004');  -- S2
select pg_temp.chk('DB-06 2人目も入れる（必要人数は2）', pg_temp.err($$select * from public.join_question_scorer('zz-t', 1)$$) = 'OK');
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000005');  -- S3
select pg_temp.chk('DB-06 必要人数に達していると「満員」', pg_temp.err($$select * from public.join_question_scorer('zz-t', 1)$$) like '%full%', pg_temp.err($$select * from public.join_question_scorer('zz-t', 1)$$));
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000006');  -- 外された人
select pg_temp.chk('DB-06 外された人は入れない', pg_temp.err($$select * from public.join_question_scorer('zz-t', 1)$$) like '%Forbidden%');
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000007');  -- 無関係な人
select pg_temp.chk('DB-06 大会のメンバーでない人は入れない', pg_temp.err($$select * from public.join_question_scorer('zz-t', 1)$$) like '%Forbidden%');
reset role;
select pg_temp.chk('DB-06 枠は2つだけ', (select count(*) from public.question_scorers where project_id='zz-t' and question_number=1) = 2);

-- ===== DB-07 set_score_vote =====
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- S1
select pg_temp.chk('DB-07 正解を付けられる', pg_temp.err($$select * from public.set_score_vote('zz-t', 1, pg_temp.eid('E2'), 'correct')$$) = 'OK');
select pg_temp.chk('DB-07 保留・不正解も付けられる', pg_temp.err($$select * from public.set_score_vote('zz-t', 1, pg_temp.eid('E3'), 'hold')$$) = 'OK');
select pg_temp.chk('DB-07 …判定は上書きできる（1人1票のまま）', pg_temp.err($$select * from public.set_score_vote('zz-t', 1, pg_temp.eid('E3'), 'correct')$$) = 'OK');
select pg_temp.chk('DB-07 …票は増えない', (select count(*) from public.score_votes where project_id='zz-t' and question_number=1 and scorer_member_id = pg_temp.mid('S1')) = 2);
select pg_temp.chk('DB-07 正解・不正解・保留以外は付けられない', pg_temp.err($$select * from public.set_score_vote('zz-t', 1, pg_temp.eid('E2'), 'maybe')$$) like '%Invalid%');
select pg_temp.chk('DB-07 受付の前でも、エントリーが有効な人（E4）の答案には付けられる',
  pg_temp.err($$select * from public.set_score_vote('zz-t', 1, pg_temp.eid('E4'), 'correct')$$) = 'OK',
  pg_temp.err($$select * from public.set_score_vote('zz-t', 1, pg_temp.eid('E4'), 'correct')$$));
select pg_temp.chk('DB-07 キャンセル済みの人の答案には付けられない',
  pg_temp.err($$select * from public.set_score_vote('zz-t', 1, pg_temp.eid('E1'), 'correct')$$) like '%キャンセル済み・キャンセル待ち%',
  pg_temp.err($$select * from public.set_score_vote('zz-t', 1, pg_temp.eid('E1'), 'correct')$$));
select pg_temp.chk('DB-07 別の大会のエントリーには付けられない', pg_temp.err($$select * from public.set_score_vote('zz-t', 1, gen_random_uuid(), 'correct')$$) like '%Entry not found%');
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000005');  -- S3
select pg_temp.chk('DB-07 枠が満員の問題では、判定を付けるだけでは入れない',
  pg_temp.err($$select * from public.set_score_vote('zz-t', 1, pg_temp.eid('E2'), 'correct')$$) like '%full%');
select pg_temp.chk('DB-07 枠が空いている問題なら、判定を付けた時点で自動で入る',
  pg_temp.err($$select * from public.set_score_vote('zz-t', 2, pg_temp.eid('E2'), 'correct')$$) = 'OK'
  );
reset role;
select pg_temp.chk('DB-07 …自動で入ったことが、枠に記録されている',
  exists (select 1 from public.question_scorers where project_id='zz-t' and question_number=2 and scorer_member_id = pg_temp.mid('S3')));
select pg_temp.as_user('a0000000-0000-4000-8000-000000000006');  -- 外された人
select pg_temp.chk('DB-07 外された人は付けられない', pg_temp.err($$select * from public.set_score_vote('zz-t', 2, pg_temp.eid('E2'), 'correct')$$) like '%Forbidden%');
reset role;

-- ===== DB-09 list_question_answer_cards =====
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- S1
select pg_temp.chk('DB-09 採点画面の一覧は、受付済みの人と、受付の前でもエントリーが有効な人（E2・E3・E4。キャンセルは出ない）',
  (select string_agg(entry_number::text, ',' order by entry_number) from public.list_question_answer_cards('zz-t', 1)) = '2,3,4',
  (select string_agg(entry_number::text, ',' order by entry_number) from public.list_question_answer_cards('zz-t', 1)));
select pg_temp.chk('DB-09 …個人情報の列を含まない',
  pg_get_function_result('public.list_question_answer_cards(text,integer)'::regprocedure) !~* '(pii|hash|email)');
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000007');  -- 無関係な人
select pg_temp.chk('DB-09 大会のメンバーでない人には、何も返らない', (select count(*) from public.list_question_answer_cards('zz-t', 1)) = 0);
reset role;

-- ===== DB-08 complete_question_scoring（2人とも完了で、確定する）=====
-- S1: E2=正解, E3=正解, E4=正解。S2: E2=正解, E3=不正解, E4=正解（E3 は意見が割れる。E4 は受付の前）
select pg_temp.as_user('a0000000-0000-4000-8000-000000000004');  -- S2
select pg_temp.chk('S2 の判定を付ける', pg_temp.err($$select * from public.set_score_vote('zz-t', 1, pg_temp.eid('E2'), 'correct')$$) = 'OK'
  and pg_temp.err($$select * from public.set_score_vote('zz-t', 1, pg_temp.eid('E3'), 'wrong')$$) = 'OK'
  and pg_temp.err($$select * from public.set_score_vote('zz-t', 1, pg_temp.eid('E4'), 'correct')$$) = 'OK');
reset role;
-- 未採点が残っている間は、完了にできない(受付済みの人の答案 E3 の判定を、一時的に消して確かめる)
create temp table held_vote as select * from public.score_votes where project_id='zz-t' and question_number=1 and entry_id = pg_temp.eid('E3') and scorer_member_id = pg_temp.mid('S1');
delete from public.score_votes where id in (select id from held_vote);
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- S1
select pg_temp.chk('DB-08 自分の未採点の答案が残っていると、完了にできない',
  pg_temp.err($$select * from public.complete_question_scoring('zz-t', 1)$$) like '%まだ採点していない答案%',
  pg_temp.err($$select * from public.complete_question_scoring('zz-t', 1)$$));
reset role;
select pg_temp.chk('DB-08 …枠は未完了のまま',
  (select completed_at is null from public.question_scorers where project_id='zz-t' and question_number=1 and scorer_member_id = pg_temp.mid('S1')));
insert into public.score_votes select * from held_vote;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- S1 が先に完了
create temp table c1 as select * from public.complete_question_scoring('zz-t', 1);
reset role;
select pg_temp.chk('DB-08 1人だけ完了しても、確定しない（必要人数は2）', (select finalized_count from c1) = 0 and (select count(*) from public.final_results where project_id='zz-t') = 0);
select pg_temp.as_user('a0000000-0000-4000-8000-000000000004');  -- S2 が完了
create temp table c2 as select * from public.complete_question_scoring('zz-t', 1);
reset role;
select pg_temp.chk('DB-08 必要人数が完了すると、全員一致した答案だけが確定する（E2・E4=正解。意見が割れた E3 は確定しない）',
  (select finalized_count from c2) = 2
  and (select result from public.final_results where project_id='zz-t' and question_number=1 and entry_id = pg_temp.eid('E2')) = 'correct'
  and (select result from public.final_results where project_id='zz-t' and question_number=1 and entry_id = pg_temp.eid('E4')) = 'correct'
  and not exists (select 1 from public.final_results where project_id='zz-t' and entry_id = pg_temp.eid('E3')),
  (select string_agg(question_number || ':' || result, ',') from public.final_results where project_id='zz-t'));
-- 受付の前の人（E4）は、確定しても、順位・出力の正解には入らない。あとで受付すると、確定した点数を持つ
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者
create temp table ce_before as select * from public.list_correct_entries('zz-t');
reset role;
update public.entries set checked_in = true where id = pg_temp.eid('E4');
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者
create temp table ce_after as select * from public.list_correct_entries('zz-t');
reset role;
update public.entries set checked_in = false where id = pg_temp.eid('E4');
select pg_temp.chk('DB-08 受付の前の人（E4）は、確定していても、順位・出力の正解に入らない',
  (select not ((select entry_number from public.entries where id = pg_temp.eid('E4')) = any(entry_numbers)) from ce_before where question_number = 1),
  (select entry_numbers::text from ce_before where question_number = 1));
select pg_temp.chk('DB-08 …採点のあとで受付すると、確定した点数を持つ（0点にならない）',
  (select (select entry_number from public.entries where id = pg_temp.eid('E4')) = any(entry_numbers) from ce_after where question_number = 1),
  (select entry_numbers::text from ce_after where question_number = 1));
select pg_temp.chk('DB-08 確定は履歴（score_events）に残る', exists (select 1 from public.score_events where project_id='zz-t' and event_type='finalized'));

-- 完了したあとは、判定を変えられない(変えると確定が追従しない)
select pg_temp.as_user('a0000000-0000-4000-8000-000000000004');  -- S2（問題1を完了済み）
select pg_temp.chk('DB-07 採点を完了した問題の判定は、変えられない',
  pg_temp.err($$select * from public.set_score_vote('zz-t', 1, pg_temp.eid('E3'), 'correct')$$) like '%完了した問題の判定は変更できません%',
  pg_temp.err($$select * from public.set_score_vote('zz-t', 1, pg_temp.eid('E3'), 'correct')$$));
reset role;
select pg_temp.chk('DB-07 …票は元のまま（E3 の S2 は不正解）',
  (select result from public.score_votes where project_id='zz-t' and question_number=1 and entry_id = pg_temp.eid('E3') and scorer_member_id = pg_temp.mid('S2')) = 'wrong');
select pg_temp.as_user('a0000000-0000-4000-8000-000000000004');
select pg_temp.chk('DB-07 …完了していない別の問題なら、判定を付けられる',
  pg_temp.err($$select * from public.set_score_vote('zz-t', 3, pg_temp.eid('E2'), 'correct')$$) = 'OK');
reset role;

-- ===== DB-09 list_score_conflicts / DB-10 resolve_score_conflict =====
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- S1（管理者でない）
select pg_temp.chk('DB-09 要確認の一覧は、管理者でないと何も返らない', (select count(*) from public.list_score_conflicts('zz-t')) = 0);
select pg_temp.chk('DB-10 採点者は、最終判定を決められない', pg_temp.err($$select * from public.resolve_score_conflict('zz-t', 1, pg_temp.eid('E3'), 'correct')$$) like '%Forbidden%');
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者
select pg_temp.chk('DB-09 管理者は、要確認の答案を、票つきで取得できる（E3: 票が2、最終判定なし）',
  exists (select 1 from public.list_score_conflicts('zz-t') c where c.entry_id = pg_temp.eid('E3') and c.final_result is null and jsonb_array_length(c.votes) = 2),
  (select string_agg(entry_number::text || ':' || coalesce(final_result,'-'), ',') from public.list_score_conflicts('zz-t')));
select pg_temp.chk('DB-09 …判定が一致した受付の前の人（E4）は含まれない（確定済み）', not exists (select 1 from public.list_score_conflicts('zz-t') c where c.entry_id = pg_temp.eid('E4')));
select pg_temp.chk('DB-09 …キャンセル済みの人（E1）は含まれない', not exists (select 1 from public.list_score_conflicts('zz-t') c where c.entry_id = pg_temp.eid('E1')));
select pg_temp.chk('DB-09 …別解（模範解答の alt_answers）が返る',
  exists (select 1 from public.list_score_conflicts('zz-t') c where c.question_number = 1 and c.model_answer = '東京' and c.model_alt_answers @> array['Tokyo']));
select pg_temp.chk('DB-10 管理者は最終判定を決められる（不正解）', pg_temp.err($$select * from public.resolve_score_conflict('zz-t', 1, pg_temp.eid('E3'), 'wrong')$$) = 'OK');
select pg_temp.chk('DB-10 正解・不正解・保留以外は断る', pg_temp.err($$select * from public.resolve_score_conflict('zz-t', 1, pg_temp.eid('E3'), 'x')$$) like '%Invalid%');
select pg_temp.chk('DB-10 決めたあとで、もう一度変えられる（履歴は conflict_resolved → final_changed）',
  pg_temp.err($$select * from public.resolve_score_conflict('zz-t', 1, pg_temp.eid('E3'), 'hold')$$) = 'OK');
reset role;
select pg_temp.chk('DB-10 最終判定が保存され、決めた人が記録される',
  (select result from public.final_results where project_id='zz-t' and question_number=1 and entry_id = pg_temp.eid('E3')) = 'hold'
  and (select decided_by from public.final_results where project_id='zz-t' and question_number=1 and entry_id = pg_temp.eid('E3')) = pg_temp.mid('Admin'));
select pg_temp.chk('DB-10 履歴に 2 件（conflict_resolved は古い値なし、final_changed は古い値あり）',
  (select array_agg(event_type || ':' || coalesce(old_result, '-') || '>' || new_result order by event_type) from public.score_events where project_id='zz-t' and entry_id = pg_temp.eid('E3') and event_type in ('conflict_resolved','final_changed')) = array['conflict_resolved:->wrong', 'final_changed:wrong>hold'],
  (select array_agg(event_type || ':' || coalesce(old_result, '-') || '>' || new_result order by event_type)::text from public.score_events where project_id='zz-t' and entry_id = pg_temp.eid('E3') and event_type in ('conflict_resolved','final_changed')));

-- ===== DB-10a release_question_scorer =====
select pg_temp.as_user('a0000000-0000-4000-8000-000000000004');  -- S2 が、S3 の問題2の枠を解放する
select pg_temp.chk('DB-10a メンバーなら誰でも、他の人の未完了の枠を解放できる',
  pg_temp.err($$select * from public.release_question_scorer('zz-t', 2, pg_temp.mid('S3'))$$) = 'OK',
  pg_temp.err($$select * from public.release_question_scorer('zz-t', 2, pg_temp.mid('S3'))$$));
reset role;
select pg_temp.chk('DB-10a …その人のその問題の判定も消える。枠も消える',
  not exists (select 1 from public.score_votes where project_id='zz-t' and question_number=2 and scorer_member_id = pg_temp.mid('S3'))
  and not exists (select 1 from public.question_scorers where project_id='zz-t' and question_number=2 and scorer_member_id = pg_temp.mid('S3')));
select pg_temp.chk('DB-10a …監査ログに残る', exists (select 1 from public.audit_logs where project_id='zz-t' and action='question_slot.release'));
select pg_temp.as_user('a0000000-0000-4000-8000-000000000005');  -- S3
select pg_temp.chk('DB-10a 完了した枠は解放できない', pg_temp.err($$select * from public.release_question_scorer('zz-t', 1, pg_temp.mid('S1'))$$) <> 'OK',
  pg_temp.err($$select * from public.release_question_scorer('zz-t', 1, pg_temp.mid('S1'))$$));
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000007');  -- 無関係な人
select pg_temp.chk('DB-10a 大会のメンバーでない人は解放できない', pg_temp.err($$select * from public.release_question_scorer('zz-t', 2, pg_temp.mid('S3'))$$) <> 'OK');
reset role;

-- ===== DB-26 確定のあとでも直せる（decided_kind・list_question_review・list_admin_overrides）=====
reset role;
select pg_temp.chk('DB-26 全員一致で自動に確定した記録は auto、管理者が決めた記録は admin',
  (select decided_kind from public.final_results where project_id='zz-t' and question_number=1 and entry_id = pg_temp.eid('E2')) = 'auto'
  and (select decided_kind from public.final_results where project_id='zz-t' and question_number=1 and entry_id = pg_temp.eid('E3')) = 'admin',
  (select string_agg(entry_id::text || ':' || decided_kind, ',') from public.final_results where project_id='zz-t' and question_number=1));
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者
select pg_temp.chk('DB-26 管理者は、1つの問題の、採点の対象の全員の答案を、確定済みも含めて取得できる',
  (select count(*) from public.list_question_review('zz-t', 1)) = 3
  and exists (select 1 from public.list_question_review('zz-t', 1) r where r.entry_id = pg_temp.eid('E2') and r.final_result = 'correct' and r.decided_kind = 'auto' and jsonb_array_length(r.votes) = 2)
  and exists (select 1 from public.list_question_review('zz-t', 1) r where r.entry_id = pg_temp.eid('E3') and r.final_result = 'hold' and r.decided_kind = 'admin'),
  (select string_agg(entry_number::text || ':' || coalesce(final_result, '-') || ':' || coalesce(decided_kind, '-'), ',') from public.list_question_review('zz-t', 1)));
select pg_temp.chk('DB-26 …受付の前の人（E4）も含まれる。キャンセル済みの人（E1）は含まれない',
  exists (select 1 from public.list_question_review('zz-t', 1) r where r.entry_id = pg_temp.eid('E4') and r.final_result = 'correct')
  and not exists (select 1 from public.list_question_review('zz-t', 1) r where r.entry_id = pg_temp.eid('E1')));
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- S1（管理者でない）
select pg_temp.chk('DB-26 採点者には、全員の答案は返らない', (select count(*) from public.list_question_review('zz-t', 1)) = 0);
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者
select pg_temp.chk('DB-26 判定が割れた答案（E3）を管理者が決めたものは、「覆したもの」の一覧に出ない（要確認に出るため）',
  not exists (select 1 from public.list_admin_overrides('zz-t') r where r.entry_id = pg_temp.eid('E3')));
select pg_temp.chk('DB-26 管理者は、全員一致だった答案（E2）の確定を、いつでも覆せる', pg_temp.err($$select * from public.resolve_score_conflict('zz-t', 1, pg_temp.eid('E2'), 'wrong')$$) = 'OK');
select * from public.resolve_score_conflict('zz-t', 1, pg_temp.eid('E2'), 'wrong');
select pg_temp.chk('DB-26 …覆した答案は、「覆したもの」の一覧に、管理者の決定として出る',
  exists (select 1 from public.list_admin_overrides('zz-t') r where r.entry_id = pg_temp.eid('E2') and r.question_number = 1 and r.final_result = 'wrong' and r.decided_kind = 'admin' and jsonb_array_length(r.votes) = 2),
  (select string_agg(entry_number::text || ':' || coalesce(final_result, '-'), ',') from public.list_admin_overrides('zz-t')));
select * from public.resolve_score_conflict('zz-t', 1, pg_temp.eid('E2'), 'correct');
select pg_temp.chk('DB-26 覆した答案を、採点者の判定どおりに戻すと、自動の結果に戻り、「覆したもの」の一覧から消える',
  (select decided_kind from public.final_results where project_id='zz-t' and question_number=1 and entry_id = pg_temp.eid('E2')) = 'auto'
  and (select result from public.final_results where project_id='zz-t' and question_number=1 and entry_id = pg_temp.eid('E2')) = 'correct'
  and not exists (select 1 from public.list_admin_overrides('zz-t') r where r.entry_id = pg_temp.eid('E2')));
select pg_temp.chk('DB-26 …判定が割れていた答案（E3）を決めた記録は、管理者のまま',
  (select decided_kind from public.final_results where project_id='zz-t' and question_number=1 and entry_id = pg_temp.eid('E3')) = 'admin');
select pg_temp.chk('DB-26 確定で正解の人の受付番号が、問題ごとに返る（E2 は第1問で正解。E3（保留）は入らない）',
  exists (select 1 from public.list_correct_entries('zz-t') r where r.question_number = 1 and (select entry_number from public.entries where id = pg_temp.eid('E2')) = any(r.entry_numbers))
  and not exists (select 1 from public.list_correct_entries('zz-t') r where r.question_number = 1 and (select entry_number from public.entries where id = pg_temp.eid('E3')) = any(r.entry_numbers)));
select * from public.resolve_score_conflict('zz-t', 1, pg_temp.eid('E2'), 'wrong');
select pg_temp.chk('DB-26 …もう一度覆すと、また一覧に出る', exists (select 1 from public.list_admin_overrides('zz-t') r where r.entry_id = pg_temp.eid('E2') and r.final_result = 'wrong'));
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- S1（管理者でない）
select pg_temp.chk('DB-26 採点者には、「覆したもの」の一覧は返らない', (select count(*) from public.list_admin_overrides('zz-t')) = 0);
select pg_temp.chk('DB-26 採点者は、確定を覆せない', pg_temp.err($$select * from public.resolve_score_conflict('zz-t', 1, pg_temp.eid('E2'), 'correct')$$) <> 'OK');
reset role;


-- ===== DB-13 招待 =====
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者
select pg_temp.chk('DB-13 採点者は招待を発行できない（サーバー経由のみ）。管理者も直接は呼べない', pg_temp.err($$select * from public.create_scorer_invite('zz-t', repeat('a', 64), 1, 'a0000000-0000-4000-8000-000000000002')$$) <> 'OK');
reset role;
create temp table inv as select * from public.create_scorer_invite('zz-t', repeat('a', 64), 1, 'a0000000-0000-4000-8000-000000000002');
select pg_temp.chk('DB-13 発行した招待は、ハッシュだけが保存され、上限1・採点者・7日', (select max_uses from public.project_invites where project_id='zz-t') = 1
  and (select token_hash from public.project_invites where project_id='zz-t') = repeat('a', 64)
  and (select expires_at - created_at from public.project_invites where project_id='zz-t') = interval '7 days');
select pg_temp.chk('DB-13 招待で参加できる', pg_temp.err($$select * from public.redeem_scorer_invite(repeat('a', 64), 'a0000000-0000-4000-8000-000000000007', 'X')$$) = 'OK');
select pg_temp.chk('DB-13 …採点者として入る', (select role from public.project_members where project_id='zz-t' and user_id='a0000000-0000-4000-8000-000000000007') = 'scorer');
select pg_temp.chk('DB-13 上限（1人）に達したら、次の人は参加できない', pg_temp.err($$select * from public.redeem_scorer_invite(repeat('a', 64), 'a0000000-0000-4000-8000-000000000008', 'Y')$$) like '%exhausted%');
select pg_temp.chk('DB-13 すでに参加している人は、使用回数を増やさずに通る',
  (select already_member from public.redeem_scorer_invite(repeat('a', 64), 'a0000000-0000-4000-8000-000000000007', 'X')) = true
  and (select use_count from public.project_invites where project_id='zz-t') = 1);
select pg_temp.chk('DB-13 外されたメンバーは、招待を使っても戻れない', pg_temp.err($$select * from public.redeem_scorer_invite(repeat('a', 64), 'a0000000-0000-4000-8000-000000000006', 'R')$$) like '%removed%');
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- S1
select pg_temp.chk('DB-13 採点者は、招待を失効させられない', pg_temp.err($$select * from public.revoke_scorer_invite((select id from public.project_invites where project_id='zz-t'))$$) <> 'OK',
  pg_temp.err($$select * from public.revoke_scorer_invite((select id from public.project_invites where project_id='zz-t'))$$));
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');
create temp table inv_id as select id from public.project_invites where project_id='zz-t';
grant select on inv_id to public;
select pg_temp.chk('DB-13 管理者は、招待を失効させられる', pg_temp.err($$select * from public.revoke_scorer_invite((select id from inv_id))$$) = 'OK', pg_temp.err($$select * from public.revoke_scorer_invite((select id from inv_id))$$));
reset role;
select pg_temp.chk('DB-13 失効した招待は使えない', pg_temp.err($$select * from public.redeem_scorer_invite(repeat('a', 64), 'a0000000-0000-4000-8000-000000000008', 'Y')$$) like '%revoked%');
select pg_temp.chk('DB-13 存在しないトークンは使えない', pg_temp.err($$select * from public.redeem_scorer_invite(repeat('b', 64), 'a0000000-0000-4000-8000-000000000008', 'Y')$$) like '%Invalid%');

-- ===== DB-16 / DB-17 サービス専用の関数 =====
select pg_temp.chk('DB-16 rate_limit_hit は排他制御つきで数え、直前までの件数を返す（0, 1, 2）',
  (select array_agg(public.rate_limit_hit('zz-bucket', 'zz-scope', 600, 10, 'zz-t')) from generate_series(1, 3)) = array[0, 1, 2],
  (select array_agg(public.rate_limit_hit('zz-bucket', 'zz-scope2', 600, 10, 'zz-t'))::text from generate_series(1, 3)));
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者でも
select pg_temp.chk('DB-16 ログイン済みの利用者は、rate_limit_hit を呼べない', pg_temp.err($$select public.rate_limit_hit('x', 'y', 60, 5, null)$$) <> 'OK');
select pg_temp.chk('DB-17 …log_service_event・log_audit_event も呼べない（偽の記録を作れない）',
  pg_temp.err($$select public.log_service_event('zz-t', 'forged', null, 'staff', null, null, null, null)$$) <> 'OK'
  and pg_temp.err($$select public.log_audit_event('zz-t', 'forged', null, null, null, null)$$) <> 'OK');
select pg_temp.chk('DB-17 …audit_logs に直接書けない', pg_temp.err($$insert into public.audit_logs(project_id, action) values ('zz-t', 'forged')$$) <> 'OK');
reset role;
select pg_temp.chk('DB-17 log_service_event（サービス側）は呼べる', pg_temp.err($$select public.log_service_event('zz-t', 'entry.checkin', null, 'staff', null, null, null, '{"checked_in":true}'::jsonb)$$) = 'OK');
select pg_temp.chk('DB-17 …監査ログに書かれる', exists (select 1 from public.audit_logs where project_id='zz-t' and action='entry.checkin'));

-- ===== DB-19 メンバーの権限（RLS）=====
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- 採点者 S1
select pg_temp.chk('DB-19 採点者は、鍵の保管庫（権限なし）・監査ログ（0件）・招待のトークンハッシュを読めない',
  pg_temp.err($$select * from public.project_private_keys$$) <> 'OK'
  and (select count(*) from public.audit_logs) = 0
  and pg_temp.err($$select token_hash from public.project_invites limit 1$$) <> 'OK');
select pg_temp.chk('DB-19 採点者は、エントリーの暗号化列・ハッシュ列を読めない',
  pg_temp.err($$select encrypted_pii from public.entries limit 1$$) <> 'OK'
  and pg_temp.err($$select email_hash_v2 from public.entries limit 1$$) <> 'OK'
  and pg_temp.err($$select disclosure_password_hash_v2 from public.entries limit 1$$) <> 'OK');
select pg_temp.chk('DB-19 採点者は、管理系の表を書き換えられない（entries・projects・final_results・model_answers・project_members・answer_pages。0行か拒否）',
  pg_temp.affected($$update public.entries set checked_in = true where project_id='zz-t'$$) <= 0
  and pg_temp.affected($$update public.projects set name = 'hacked' where id='zz-t'$$) <= 0
  and pg_temp.affected($$update public.final_results set result = 'correct'$$) <= 0
  and pg_temp.affected($$update public.model_answers set answer = 'x'$$) <= 0
  and pg_temp.affected($$update public.project_members set role = 'owner' where project_id='zz-t'$$) <= 0
  and pg_temp.affected($$delete from public.answer_pages$$) <= 0);
select pg_temp.chk('DB-19 採点者は、他人の判定を書き換えられない（自分の判定だけ）',
  pg_temp.affected('update public.score_votes set result = ''wrong'' where scorer_member_id <> ''' || pg_temp.mid('S1') || '''') <= 0);
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者
select pg_temp.chk('DB-19 管理者は、監査ログを読める', (select count(*) from public.audit_logs where project_id='zz-t') > 0);
select pg_temp.chk('DB-19 管理者でも、鍵の保管庫は直接読めない（サーバー経由のみ）', pg_temp.err($$select * from public.project_private_keys$$) <> 'OK' and pg_temp.err($$insert into public.project_private_keys(project_id, encrypted_private_key) values ('zz-t', 'x')$$) <> 'OK');
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000006');  -- 外された人
select pg_temp.chk('DB-19 外された人は、大会も、メンバーも、判定も読めない',
  (select count(*) from public.projects where id='zz-t') = 0
  and (select count(*) from public.final_results where project_id='zz-t') = 0
  and (select count(*) from public.score_votes where project_id='zz-t') = 0
  and (select count(*) from public.list_question_answer_cards('zz-t', 1)) = 0);
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000008');  -- 大会と関係のない人（Y）
select pg_temp.chk('DB-19 関係のない人は、他の大会のデータを読めない',
  (select count(*) from public.projects where id='zz-t') = 0
  and (select count(*) from public.project_members where project_id='zz-t') = 0
  and (select count(*) from public.model_answers where project_id='zz-t') = 0);
reset role;

-- ===== DB-20 Realtime / DB-21 バケット / DB-24 補助の関数 =====
select pg_temp.chk('DB-20 Realtime の配信対象に public_entry_list がある（エントリーリストが使う）',
  exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='public_entry_list'),
  (select string_agg(tablename, ',') from pg_publication_tables where pubname='supabase_realtime' and schemaname='public'));
select pg_temp.chk('DB-20 Realtime の配信対象に、個人情報の表（entries）が入っていない',
  not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename in ('entries','project_private_keys','project_invites','audit_logs')));
select pg_temp.chk('DB-21 答案のバケットは、どちらも非公開',
  (select count(*) from storage.buckets where id in ('answer-pages','answer-cells') and public = false) = 2,
  (select string_agg(id || ':' || public::text, ',') from storage.buckets));
select pg_temp.chk('DB-21 バケットの読み取りはメンバーのみ、書き込みは管理者のみ（4つの方針）',
  (select count(*) from pg_policies where schemaname='storage' and tablename='objects' and policyname in ('answer_cells_storage_select_member','answer_cells_storage_write_admin','answer_pages_storage_select_member','answer_pages_storage_write_admin')) = 4
  and not exists (select 1 from pg_policies where schemaname='storage' and tablename='objects' and (qual ilike '%answer-%' or with_check ilike '%answer-%') and roles::text ~ 'anon'));
select pg_temp.chk('DB-24 旧関数（cancel_entry_atomic・join_project_with_scorer_code）は、もうない',
  not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('cancel_entry_atomic','join_project_with_scorer_code')));
select pg_temp.chk('DB-24 全部の表で RLS が有効（public スキーマ）',
  not exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and not c.relrowsecurity),
  (select string_agg(c.relname, ',') from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and not c.relrowsecurity));

-- ===== DB-29 解答欄の画像づくりの待ち行列（全体の上限・進み具合・作り直し）=====
reset role;
select pg_temp.chk('DB-29 用紙を取る関数は、service_role だけが呼べる（画面からは呼べない）',
  has_function_privilege('service_role', 'public.claim_answer_cell_pages(text, integer, integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.claim_answer_cell_pages(text, integer, integer)', 'execute')
  and not has_function_privilege('anon', 'public.claim_answer_cell_pages(text, integer, integer)', 'execute'));
-- 本番の大会の作業(ほかの用紙が作成中)があっても崩れないよう、上限は、いまの作成中の数を基準にする
create temp table cap0 as select (select count(*)::integer from public.answer_pages a where a.cells->'cellGeneration'->>'status' = 'processing' and nullif(a.cells->'cellGeneration'->>'startedAt', '')::timestamptz > now() - interval '1 minute') as n;
create temp table claim1 as select * from public.claim_answer_cell_pages('zz-t', 10, (select n from cap0) + 2);
create temp table claim2 as select * from public.claim_answer_cell_pages('zz-t', 10, (select n from cap0) + 2);
create temp table claim3 as select * from public.claim_answer_cell_pages('zz-t', 10, (select n from cap0) + 3);
select pg_temp.chk('DB-29 「作成中」が上限（2枚）に達したら、それ以上は取らせない。上限を上げれば、残りを取れる',
  (select count(*) from claim1) = 2
  and (select count(*) from claim2) = 0
  and (select count(*) from claim3) = 1
  and not exists (select 1 from claim1 c1 join claim3 c3 on c1.id = c3.id),
  (select count(*) from claim1)::text || '/' || (select count(*) from claim2)::text || '/' || (select count(*) from claim3)::text || ' cap0=' || (select n from cap0)::text || ' pages=' || coalesce((select string_agg(coalesce(cells->'cellGeneration'->>'status', '-'), ',') from public.answer_pages where project_id = 'zz-t'), 'none'));
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者
select pg_temp.chk('DB-29 管理者は、進み具合を取得できる（用紙の数・作成中の数）',
  (select total_pages from public.answer_cell_progress('zz-t')) >= 3
  and (select in_flight_pages from public.answer_cell_progress('zz-t')) = 3,
  (select total_pages::text || '/' || in_flight_pages::text from public.answer_cell_progress('zz-t')));
select pg_temp.chk('DB-29 管理者は、画像が見つからない問題を「作り直す」に戻せる（第1問を失敗にして、一部できている状態にする）',
  pg_temp.err($$select public.mark_answer_cell_missing('zz-t', pg_temp.eid('E2'), 1)$$) = 'OK');
select public.mark_answer_cell_missing('zz-t', pg_temp.eid('E2'), 1);
reset role;
select pg_temp.chk('DB-29 …その用紙の第1問は failed、状態は partial になる',
  (select cells->'cellGeneration'->'questions'->>'q1' from public.answer_pages where entry_id = pg_temp.eid('E2')) = 'failed'
  and (select cells->'cellGeneration'->>'status' from public.answer_pages where entry_id = pg_temp.eid('E2')) = 'partial');
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- S1（管理者でない）
select pg_temp.chk('DB-29 採点者には、進み具合は返らず、作り直しにも戻せない',
  (select count(*) from public.answer_cell_progress('zz-t')) = 0
  and pg_temp.err($$select public.mark_answer_cell_missing('zz-t', pg_temp.eid('E2'), 1)$$) like '%Forbidden%');
reset role;

-- ===== DB-27 答案・採点が始まったあとは、問題数と採点者数を変えられない =====
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者
select pg_temp.chk('DB-27 答案が読み込まれていると、問題数は変えられない',
  exists (select 1 from public.answer_pages where project_id='zz-t')
  and pg_temp.err($$update public.projects set question_count = 50 where id='zz-t'$$) like '%問題数は変えられません%',
  pg_temp.err($$update public.projects set question_count = 50 where id='zz-t'$$));
reset role;
insert into public.question_scorers (project_id, question_number, scorer_member_id) values ('zz-t', 1, pg_temp.mid('S1')) on conflict do nothing;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者
select pg_temp.chk('DB-27 採点の枠があると、採点者数は変えられない',
  exists (select 1 from public.question_scorers where project_id='zz-t')
  and pg_temp.err($$update public.projects set required_scorers = 3 where id='zz-t'$$) like '%採点者数は変えられません%',
  pg_temp.err($$update public.projects set required_scorers = 3 where id='zz-t'$$));
select pg_temp.chk('DB-27 同じ値のままなら、更新できる', pg_temp.err($$update public.projects set question_count = question_count, required_scorers = required_scorers where id='zz-t'$$) = 'OK');
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- S1（管理者でない）
select pg_temp.chk('DB-27 採点者は「答案と採点を消す」を実行できない', pg_temp.err($$select * from public.clear_answers_and_scoring('zz-t')$$) like '%Forbidden%',
  pg_temp.err($$select * from public.clear_answers_and_scoring('zz-t')$$));
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者
create temp table clr as select * from public.clear_answers_and_scoring('zz-t');
select pg_temp.chk('DB-27 管理者が実行すると、答案・枠・判定・確定・履歴が消え、エントリーは残る',
  (select answer_pages_deleted from clr) >= 1
  and (select count(*) from public.answer_pages where project_id='zz-t') = 0
  and (select count(*) from public.question_scorers where project_id='zz-t') = 0
  and (select count(*) from public.score_votes where project_id='zz-t') = 0
  and (select count(*) from public.final_results where project_id='zz-t') = 0
  and (select count(*) from public.entries where project_id='zz-t') > 0,
  (select answer_pages_deleted::text from clr));
select pg_temp.chk('DB-27 …監査ログに残る', exists (select 1 from public.audit_logs where project_id='zz-t' and action='answers_and_scoring_cleared' and actor_member_id = pg_temp.mid('Admin')));
update public.projects set question_count = 50, required_scorers = 3 where id='zz-t';
select pg_temp.chk('DB-27 消したあとは、問題数も採点者数も変えられる',
  (select question_count from public.projects where id='zz-t') = 50
  and (select required_scorers from public.projects where id='zz-t') = 3);
reset role;

-- ===== DB-28 成績照会は、全問が確定したあとだけ（scoring_confirmation）=====
reset role;
select pg_temp.chk('DB-28 service_role だけが呼べる（anon・authenticated・public は呼べない）',
  has_function_privilege('service_role', 'public.scoring_confirmation(text)', 'execute')
  and not has_function_privilege('authenticated', 'public.scoring_confirmation(text)', 'execute')
  and not has_function_privilege('anon', 'public.scoring_confirmation(text)', 'execute'));
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者
select pg_temp.chk('DB-28 管理者でも、画面からは呼べない', pg_temp.err($$select * from public.scoring_confirmation('zz-t')$$) <> 'OK');
reset role;
select pg_temp.chk('DB-28 採点が終わっていない大会は、確定していない（完了した問題が足りない）',
  (select confirmed from public.scoring_confirmation('zz-t')) = false
  and (select completed_questions from public.scoring_confirmation('zz-t')) < (select total_questions from public.scoring_confirmation('zz-t')));
select pg_temp.chk('DB-28 問題ごとの内部の関数は、画面から呼べない', not has_function_privilege('authenticated', 'public.question_confirmation_rows(text)', 'execute') and not has_function_privilege('anon', 'public.question_confirmation_rows(text)', 'execute'));
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者
select pg_temp.chk('DB-28 管理者は、問題ごとの確定の状態（問題数ぶん）を取得できる。まだ1問も確定していない',
  (select count(*) from public.list_question_confirmation('zz-t')) = (select question_count from public.projects where id='zz-t')
  and not exists (select 1 from public.list_question_confirmation('zz-t') where confirmed));
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- S1（管理者でない）
select pg_temp.chk('DB-28 採点者には、問題ごとの確定の状態は返らない', (select count(*) from public.list_question_confirmation('zz-t')) = 0);
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者
select pg_temp.chk('DB-28 管理者は、問題ごとの正解者（問題数ぶんの行）を取得できる', (select count(*) from public.list_correct_entries('zz-t')) = (select question_count from public.projects where id='zz-t'));
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- S1（管理者でない）
select pg_temp.chk('DB-28 採点者には、問題ごとの正解者は返らない', (select count(*) from public.list_correct_entries('zz-t')) = 0);
reset role;
select pg_temp.chk('DB-28 存在しない大会は、行を返さない（確定とは言わない）', (select count(*) from public.scoring_confirmation('zz-none')) = 0);

-- ===== DB-31 空欄の答案は、通常の採点から外れ、「空欄」(問題数 + 1 番の枠)で採点する =====
reset role;
update public.projects set question_count = 10, required_scorers = 2 where id = 'zz-t';
delete from public.answer_pages where project_id = 'zz-t';
insert into public.answer_pages (project_id, entry_id, storage_path, cells)
select 'zz-t', id, 'zz-t/' || entry_number || '/page.webp',
  '{"pageWidth": 800, "regions": {"q1": {"x":0}, "q2": {"x":0}}}'::jsonb
  || case entry_name
       when 'E2' then '{"blankCells": {"version": "blank-v1", "questions": ["q1", "q2"]}}'::jsonb
       when 'E3' then '{"blankCells": {"version": "blank-v1", "questions": ["q2", "q999", "x"]}}'::jsonb
       else '{"blankCells": null}'::jsonb end
from public.entries where project_id = 'zz-t' and entry_name in ('E2', 'E3', 'E4');
update public.entries set status = 'registered' where project_id = 'zz-t' and entry_name = 'E4' and checked_in = false;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- S1
select pg_temp.chk('DB-31 答案の一覧に、空欄の印がつく(印のない答案は空欄ではない)',
  (select string_agg(r.is_blank::text, ',' order by e.entry_name) from public.list_question_answer_cards('zz-t', 1) r join public.entries e on e.id = r.entry_id) = 'true,false,false');
select pg_temp.chk('DB-31 送る前は、「空欄」のカードに何も入らない', (select count(*) from public.list_blank_summary('zz-t')) = 0);
select pg_temp.chk('DB-31 送る前の空欄は、採点できない',
  pg_temp.err($$select public.set_score_vote('zz-t', 1, pg_temp.eid('E2'), 'correct')$$) like '%空欄と判定されています%');
select pg_temp.chk('DB-31 採点者は、「空欄」のページの一覧を取れず、見分けることもできない',
  (select count(*) from public.list_blank_reviews('zz-t')) = 0
  and pg_temp.err($$select public.review_blanks('zz-t', 1, array[]::uuid[], array[pg_temp.eid('E2')])$$) like '%Forbidden%'
  and pg_temp.err($$insert into public.blank_reviews(project_id, question_number, entry_id, is_blank) values ('zz-t', 1, pg_temp.eid('E2'), true)$$) like '%permission denied%');
-- 問題1の通常の採点を、2人とも終える
select public.set_score_vote('zz-t', 1, pg_temp.eid('E3'), 'wrong');
select public.set_score_vote('zz-t', 1, pg_temp.eid('E4'), 'correct');
select * from public.complete_question_scoring('zz-t', 1);
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000004');  -- S2
select public.set_score_vote('zz-t', 1, pg_temp.eid('E3'), 'wrong');
select public.set_score_vote('zz-t', 1, pg_temp.eid('E4'), 'correct');
select * from public.complete_question_scoring('zz-t', 1);
reset role;
select pg_temp.chk('DB-31 通常の問題が完了しても、空欄の答案は確定せず、確認が済むまで完了にならない(要確認には数えない)',
  (select count(*) from public.final_results where project_id='zz-t' and question_number=1) = 2
  and (select not confirmed and unresolved_blanks = 1 and unresolved_conflicts = 0 from public.question_confirmation_rows('zz-t') where question_number = 1));

-- 管理者が見分ける
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者
select pg_temp.chk('DB-31 「空欄」のページに、空欄と判定された答案が全部、未確認で出る(範囲外の番号・形のおかしい印は無視する)',
  (select string_agg(r.question_number || e.entry_name || coalesce(r.is_blank::text, '-'), ',' order by r.question_number, e.entry_name)
     from public.list_blank_reviews('zz-t') r join public.entries e on e.id = r.entry_id) = '1E2-,2E2-,2E3-');
create temp table rev1 as select * from public.review_blanks('zz-t', 1, array[]::uuid[], array[pg_temp.eid('E2'), pg_temp.eid('E4')]);
select pg_temp.chk('DB-31 空欄は × で確定する。空欄ではない答案(E4)を混ぜても、変わらない',
  (select sent_count = 0 and blank_count = 1 from rev1)
  and (select result = 'wrong' and decided_kind = 'auto' from public.final_results where project_id='zz-t' and question_number=1 and entry_id = pg_temp.eid('E2'))
  and (select result from public.final_results where project_id='zz-t' and question_number=1 and entry_id = pg_temp.eid('E4')) = 'correct'
  and (select count(*) from public.list_score_conflicts('zz-t')) = 0);
create temp table rev2 as select * from public.review_blanks('zz-t', 2, array[pg_temp.eid('E2')], array[pg_temp.eid('E2'), pg_temp.eid('E3')]);
select pg_temp.chk('DB-31 書いてあるものは送られ、残りだけが × になる(両方に入っていたら、送るほうを優先する)',
  (select sent_count = 1 and blank_count = 1 from rev2)
  and not exists (select 1 from public.final_results where project_id='zz-t' and question_number=2 and entry_id = pg_temp.eid('E2')));
select pg_temp.chk('DB-31 送ったものを、あとから空欄に戻すことはできない',
  (select blank_count from public.review_blanks('zz-t', 2, array[]::uuid[], array[pg_temp.eid('E2')])) = 0);
reset role;
select pg_temp.chk('DB-31 空欄だけの問題は、確認が済むと完了になる',
  (select confirmed from public.question_confirmation_rows('zz-t') where question_number = 1));

-- 送られた答案だけを、「空欄」のカードで採点する
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- S1
select pg_temp.chk('DB-31 「空欄」のカードには、送られた答案だけが、元の問題番号で入る',
  (select string_agg(question_number || ':' || blank_count || ':' || my_voted, ',') from public.list_blank_summary('zz-t')) = '2:1:0'
  and (select string_agg(r.blank_sent::text, ',' order by e.entry_name) from public.list_question_answer_cards('zz-t', 2) r join public.entries e on e.id = r.entry_id) = 'true,false,false');
select pg_temp.chk('DB-31 × で確定した空欄は、採点できない',
  pg_temp.err($$select public.set_score_vote('zz-t', 2, pg_temp.eid('E3'), 'correct')$$) like '%空欄と判定されています%');
select public.set_score_vote('zz-t', 2, pg_temp.eid('E2'), 'correct');
select pg_temp.chk('DB-31 送られた答案への判定は、元の問題ではなく「空欄」のカードの枠に入る',
  (select array_agg(question_number order by question_number) from public.question_scorers where project_id='zz-t' and scorer_member_id = pg_temp.mid('S1')) = array[1, 11]);
select * from public.complete_question_scoring('zz-t', 11);
reset role;
-- 解放: 通常の枠の解放では、送られた答案への判定が消えない
select pg_temp.as_user('a0000000-0000-4000-8000-000000000004');  -- S2
select public.set_score_vote('zz-t', 2, pg_temp.eid('E2'), 'hold');
select public.set_score_vote('zz-t', 2, pg_temp.eid('E4'), 'wrong');
create temp table rel_normal as select * from public.release_question_scorer('zz-t', 2, pg_temp.mid('S2'));
create temp table rel_blank as select * from public.release_question_scorer('zz-t', 11, pg_temp.mid('S2'));
select pg_temp.chk('DB-31 枠の解放では、その枠の判定だけが消える(問題2の E4 と、「空欄」のカードの E2)',
  (select deleted_votes from rel_normal) = 1 and (select deleted_votes from rel_blank) = 1
  and (select count(*) from public.score_votes where project_id='zz-t' and scorer_member_id = pg_temp.mid('S2')) = 2,
  (select deleted_votes from rel_normal) || '/' || (select deleted_votes from rel_blank));
select public.set_score_vote('zz-t', 2, pg_temp.eid('E2'), 'correct');
select * from public.complete_question_scoring('zz-t', 11);
reset role;
select pg_temp.chk('DB-31 「空欄」のカードを必要人数が完了すると、元の問題番号で確定する',
  (select result from public.final_results where project_id='zz-t' and question_number=2 and entry_id = pg_temp.eid('E2')) = 'correct'
  and not exists (select 1 from public.final_results where project_id='zz-t' and question_number > 10));

-- × で確定したあとで送る: 完了した人の枠が開き直し、増えた分だけを採点する
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者
create temp table rev3 as select * from public.review_blanks('zz-t', 1, array[pg_temp.eid('E2')], array[]::uuid[]);
reset role;
select pg_temp.chk('DB-31 × で確定した空欄も、あとから送れる。× は取り消され、カードの採点が開き直し、問題は未完了に戻る',
  (select sent_count from rev3) = 1
  and not exists (select 1 from public.final_results where project_id='zz-t' and question_number=1 and entry_id = pg_temp.eid('E2'))
  and not exists (select 1 from public.question_scorers where project_id='zz-t' and question_number = 11 and completed_at is not null)
  and (select not confirmed and unresolved_blanks = 1 from public.question_confirmation_rows('zz-t') where question_number = 1)
  and (select result from public.final_results where project_id='zz-t' and question_number=2 and entry_id = pg_temp.eid('E2')) = 'correct');
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- S1
select pg_temp.chk('DB-31 送られた答案に未判定が残っていると、カードの採点を終えられない',
  pg_temp.err($$select * from public.complete_question_scoring('zz-t', 11)$$) like '%新しく送られた答案%');
select public.set_score_vote('zz-t', 1, pg_temp.eid('E2'), 'correct');
select * from public.complete_question_scoring('zz-t', 11);
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000004');  -- S2
select public.set_score_vote('zz-t', 1, pg_temp.eid('E2'), 'hold');
select * from public.complete_question_scoring('zz-t', 11);
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者
select pg_temp.chk('DB-31 割れた答案(正解と保留)だけが、元の問題番号で要確認に出る',
  (select string_agg(question_number || ':' || (entry_id = pg_temp.eid('E2'))::text, ',') from public.list_score_conflicts('zz-t')) = '1:true',
  (select string_agg(question_number || ':' || entry_number, ',') from public.list_score_conflicts('zz-t')));
select public.resolve_score_conflict('zz-t', 1, pg_temp.eid('E2'), 'correct');
reset role;
select pg_temp.chk('DB-31 要確認で決めると、完了になる',
  (select confirmed from public.question_confirmation_rows('zz-t') where question_number = 1));
-- 判定が全員一致でも、確定していない答案は、0点のまま完了にしない
delete from public.final_results where project_id = 'zz-t' and question_number = 1 and entry_id = pg_temp.eid('E4');
select pg_temp.chk('DB-31 判定が一致していても確定していない答案があれば、完了にせず、要確認に出す',
  (select not confirmed and unresolved_conflicts = 1 from public.question_confirmation_rows('zz-t') where question_number = 1));

-- 読み込み直し
update public.answer_pages set cells = jsonb_set(cells, '{cellGeneration}', '{"version": "answer-cell-v1"}') where project_id = 'zz-t';
select pg_temp.chk('DB-31 解答欄の画像ができても、見分けた結果は残る', (select count(*) from public.blank_reviews where project_id='zz-t') = 3);
update public.answer_pages set cells = jsonb_set(cells, '{blankCells,questions}', '[]') where project_id = 'zz-t' and entry_id = pg_temp.eid('E3');
select pg_temp.chk('DB-31 読み込み直して空欄でなくなった解答欄は、空欄としての × が取り消される',
  not exists (select 1 from public.final_results where project_id='zz-t' and question_number=2 and entry_id = pg_temp.eid('E3'))
  and (select count(*) from public.blank_reviews where project_id='zz-t') = 2);

select pg_temp.as_user('a0000000-0000-4000-8000-000000000008');  -- この大会のメンバーではない人
select pg_temp.chk('DB-31 メンバー以外には、何も返らず、見分けることもできない',
  (select count(*) from public.list_blank_summary('zz-t')) = 0
  and (select count(*) from public.blank_cell_rows('zz-t')) = 0
  and (select count(*) from public.blank_reviews) = 0
  and (select count(*) from public.list_blank_reviews('zz-t')) = 0
  and pg_temp.err($$select public.review_blanks('zz-t', 2, array[]::uuid[], array[]::uuid[])$$) like '%Forbidden%');
reset role;
select pg_temp.chk('DB-31 匿名は呼べない。枠の番号を返す内部の関数は、画面からも呼べない',
  not has_function_privilege('anon', 'public.list_blank_summary(text)', 'execute')
  and not has_function_privilege('anon', 'public.review_blanks(text, integer, uuid[], uuid[])', 'execute')
  and not has_function_privilege('anon', 'public.list_blank_reviews(text)', 'execute')
  and not has_function_privilege('anon', 'public.sent_blank_rows(text)', 'execute')
  and not has_table_privilege('anon', 'public.blank_reviews', 'select')
  and not has_table_privilege('authenticated', 'public.blank_reviews', 'insert, update, delete')
  and not has_function_privilege('anon', 'public.list_question_answer_cards(text, integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.scoring_slot(text, integer, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.question_confirmation_rows(text)', 'execute'));
delete from public.answer_pages where project_id = 'zz-t';
select pg_temp.chk('DB-31 答案を消すと、見分けた結果も消える', (select count(*) from public.blank_reviews where project_id = 'zz-t') = 0);
select pg_temp.chk('DB-31 「空欄」の枠が残っている間は、問題数を変えられない(普通の問題の枠に化けるため)',
  pg_temp.err($$update public.projects set question_count = 20 where id = 'zz-t'$$) like '%空欄%');

-- ===== DB-14 reset_project_data（最後に実行）=====
select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- S1
select pg_temp.chk('DB-14 採点者はリセットできない', pg_temp.err($$select * from public.reset_project_data('zz-t')$$) like '%Forbidden%');
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者
select pg_temp.chk('DB-14 管理者はリセットできる', pg_temp.err($$select * from public.reset_project_data('zz-t')$$) = 'OK');
reset role;
select pg_temp.chk('DB-14 エントリー・答案・模範解答・採点（枠・判定・確定・履歴）が消え、受付番号が 0 に戻る。メンバーと設定は残る',
  (select count(*) from public.entries where project_id='zz-t') = 0
  and (select count(*) from public.answer_pages where project_id='zz-t') = 0
  and (select count(*) from public.model_answers where project_id='zz-t') = 0
  and (select count(*) from public.question_scorers where project_id='zz-t') = 0
  and (select count(*) from public.score_votes where project_id='zz-t') = 0
  and (select count(*) from public.final_results where project_id='zz-t') = 0
  and (select count(*) from public.score_events where project_id='zz-t') = 0
  and (select last_entry_number from public.projects where id='zz-t') = 0
  and (select count(*) from public.project_members where project_id='zz-t') >= 5
  and (select max_entries from public.projects where id='zz-t') = 5,
  (select count(*) from public.entries where project_id='zz-t')::text);
select pg_temp.chk('DB-14 公開用の一覧も空になる', (select count(*) from public.public_entry_list where project_id='zz-t') = 0);
select pg_temp.chk('DB-14 監査ログに project_data_reset が残る', exists (select 1 from public.audit_logs where project_id='zz-t' and action='project_data_reset'));

-- ===== DB-26 当日受付コードのハッシュ(entries.checkin_token_hash / checkin_token_rotation) =====
reset role;
insert into public.entries(project_id, entry_number, encrypted_pii, email_hash_v2, disclosure_password_hash_v2, entry_name, status)
  values ('zz-t', 9001, 'enc', 'zz-h-9001', 'zz-d-9001', 'C1', 'registered'), ('zz-t', 9002, 'enc', 'zz-h-9002', 'zz-d-9002', 'C2', 'registered');
select pg_temp.chk('DB-26 サーバー側(権限のある接続)は、ハッシュを書ける',
  pg_temp.affected($$update public.entries set checkin_token_hash = repeat('a', 64) where project_id='zz-t' and entry_number=9001$$) = 1);
select pg_temp.chk('DB-26 同じ大会で同じハッシュは、2人に付けられない(一意)',
  pg_temp.err($$update public.entries set checkin_token_hash = repeat('a', 64) where project_id='zz-t' and entry_number=9002$$) like '%entries_checkin_token_hash_unique%',
  pg_temp.err($$update public.entries set checkin_token_hash = repeat('a', 64) where project_id='zz-t' and entry_number=9002$$));
select pg_temp.chk('DB-26 ハッシュは 64 桁の 16 進だけ(形が違うものは入らない)',
  pg_temp.err($$update public.entries set checkin_token_hash = 'ABC' where project_id='zz-t' and entry_number=9002$$) like '%entries_checkin_token_hash_format%',
  pg_temp.err($$update public.entries set checkin_token_hash = 'ABC' where project_id='zz-t' and entry_number=9002$$));

select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者として
select pg_temp.chk('DB-26 管理者でも、画面からハッシュを書き換えられない(別のコードを受付に通せない)',
  pg_temp.err($$update public.entries set checkin_token_hash = repeat('b', 64) where project_id='zz-t' and entry_number=9002$$) ~ 'server-managed|permission denied',
  pg_temp.err($$update public.entries set checkin_token_hash = repeat('b', 64) where project_id='zz-t' and entry_number=9002$$));
select pg_temp.chk('DB-26 管理者でも、画面から rotation を変えられない',
  pg_temp.err($$update public.entries set checkin_token_rotation = 1 where project_id='zz-t' and entry_number=9002$$) ~ 'server-managed|permission denied',
  pg_temp.err($$update public.entries set checkin_token_rotation = 1 where project_id='zz-t' and entry_number=9002$$));
select pg_temp.chk('DB-26 管理者がハッシュ付きで行を足すこともできない',
  pg_temp.err($$insert into public.entries(project_id, entry_number, encrypted_pii, email_hash_v2, disclosure_password_hash_v2, checkin_token_hash) values ('zz-t', 9003, 'enc', 'zz-h-9003', 'zz-d-9003', repeat('c', 64))$$) ~ 'server-managed|row-level security|permission denied',
  pg_temp.err($$insert into public.entries(project_id, entry_number, encrypted_pii, email_hash_v2, disclosure_password_hash_v2, checkin_token_hash) values ('zz-t', 9003, 'enc', 'zz-h-9003', 'zz-d-9003', repeat('c', 64))$$));
select pg_temp.chk('DB-26 管理者は、画面から entries を直接は書き換えられない(サーバーの関数を通す。DB-30)',
  pg_temp.affected($$update public.entries set entry_name = 'C2x' where project_id='zz-t' and entry_number=9002$$) = -1);
select pg_temp.chk('DB-26 画面からは、ハッシュも rotation も読めない',
  pg_temp.err($$select checkin_token_hash from public.entries where project_id='zz-t'$$) like '%permission denied%'
  and pg_temp.err($$select checkin_token_rotation from public.entries where project_id='zz-t'$$) like '%permission denied%',
  pg_temp.err($$select checkin_token_hash from public.entries where project_id='zz-t'$$));
select pg_temp.as_anon();
select pg_temp.chk('DB-26 匿名(anon)にも、ハッシュは読めない',
  pg_temp.err($$select checkin_token_hash from public.entries$$) <> 'OK',
  pg_temp.err($$select checkin_token_hash from public.entries$$));
reset role;

-- ===== DB-30 エントリーの公開項目の修正（admin_update_entry_profile）と、消せない変更履歴（entry_profile_history）=====
reset role;
-- 参加者自身の編集（edit-entry は service_role で書く）
select set_config('role', 'service_role', true);
update public.entries set affiliation = '開成高等学校', grade = '２年' where project_id='zz-t' and entry_number=9001;
reset role;
select pg_temp.chk('DB-30 参加者の編集は、変わった項目だけ、参加者の変更として記録される',
  (select string_agg(field || ':' || coalesce(old_value, '-') || '>' || new_value || ':' || actor_kind, ',' order by field)
     from public.entry_profile_history where entry_id = (select id from public.entries where project_id='zz-t' and entry_number=9001))
    = 'affiliation:->開成高等学校:participant,grade:->２年:participant',
  (select string_agg(field || ':' || coalesce(old_value, '-') || '>' || new_value || ':' || actor_kind, ',' order by field)
     from public.entry_profile_history where entry_id = (select id from public.entries where project_id='zz-t' and entry_number=9001)));

select pg_temp.as_user('a0000000-0000-4000-8000-000000000002');  -- 管理者として
select pg_temp.chk('DB-30 管理者は、所属などを直せる',
  pg_temp.err($$select * from public.admin_update_entry_profile((select id from public.entries where project_id='zz-t' and entry_number=9001), 'C1', ' 開成高 ', '２年', null)$$) = 'OK');
select pg_temp.chk('DB-30 …直した値（前後の空白は落とす）が、公開用の一覧にも出る',
  (select affiliation from public.public_entry_list where project_id='zz-t' and entry_number=9001) = '開成高');
select pg_temp.chk('DB-30 …記録は運営の変更で、直した人（メンバー）が残る。元の入力も残っている',
  exists (select 1 from public.entry_profile_history
    where entry_id = (select id from public.entries where project_id='zz-t' and entry_number=9001)
      and field = 'affiliation' and old_value = '開成高等学校' and new_value = '開成高'
      and actor_kind = 'staff' and actor_member_id = pg_temp.mid('Admin')));
select pg_temp.chk('DB-30 同じ値を送っても、記録は増えない',
  pg_temp.err($$select * from public.admin_update_entry_profile((select id from public.entries where project_id='zz-t' and entry_number=9001), 'C1', '開成高', '２年', null)$$) = 'OK'
  and (select count(*) from public.entry_profile_history where entry_id = (select id from public.entries where project_id='zz-t' and entry_number=9001)) = 3);
select pg_temp.chk('DB-30 空・長すぎる値・選択肢にない学年は、断る',
  pg_temp.err($$select * from public.admin_update_entry_profile((select id from public.entries where project_id='zz-t' and entry_number=9001), 'C1', '  ', '２年', null)$$) like '%required%'
  and pg_temp.err($$select * from public.admin_update_entry_profile((select id from public.entries where project_id='zz-t' and entry_number=9001), 'C1', repeat('あ', 21), '２年', null)$$) like '%too long%'
  and pg_temp.err($$select * from public.admin_update_entry_profile((select id from public.entries where project_id='zz-t' and entry_number=9001), 'C1', '開成高', '７年', null)$$) like '%Invalid grade%'
  and pg_temp.err($$select * from public.admin_update_entry_profile((select id from public.entries where project_id='zz-t' and entry_number=9001), 'C1', '開成高', '２年', repeat('あ', 101))$$) like '%too long%');
select pg_temp.chk('DB-30 管理者は、記録を読めるが、書き換え・削除・追加はできない',
  (select count(*) from public.entry_profile_history where project_id='zz-t') = 3
  and pg_temp.affected($$update public.entry_profile_history set new_value = 'x' where project_id='zz-t'$$) = -1
  and pg_temp.affected($$delete from public.entry_profile_history where project_id='zz-t'$$) = -1
  and pg_temp.affected($$insert into public.entry_profile_history(project_id, entry_id, field, actor_kind) values ('zz-t', (select id from public.entries where project_id='zz-t' and entry_number=9001), 'grade', 'staff')$$) = -1);
reset role;

select pg_temp.as_user('a0000000-0000-4000-8000-000000000003');  -- 採点者 S1
select pg_temp.chk('DB-30 採点者は直せない・記録も読めない',
  pg_temp.err($$select * from public.admin_update_entry_profile(pg_temp.eid('C2'), 'x', 'x', '２年', null)$$) like '%Forbidden%'
  and (select count(*) from public.entry_profile_history) = 0);
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000007');  -- 大会に関係のない人 X
select pg_temp.chk('DB-30 大会に関係のない人は直せない',
  pg_temp.err($$select * from public.admin_update_entry_profile(pg_temp.eid('C2'), 'x', 'x', '２年', null)$$) like '%Forbidden%');
reset role;
select pg_temp.as_anon();
select pg_temp.chk('DB-30 匿名は、関数も記録も使えない',
  pg_temp.err($$select * from public.admin_update_entry_profile(gen_random_uuid(), 'x', 'x', '２年', null)$$) <> 'OK'
  and pg_temp.err($$select * from public.entry_profile_history$$) <> 'OK');
reset role;

select set_config('role', 'service_role', true);
select pg_temp.chk('DB-30 サーバー(service_role)でも、記録は書き換え・削除できない',
  pg_temp.affected($$update public.entry_profile_history set new_value = 'x' where project_id='zz-t'$$) = -1
  and pg_temp.affected($$delete from public.entry_profile_history where project_id='zz-t'$$) = -1);
reset role;
select pg_temp.chk('DB-30 表の所有者でも、記録は書き換え・削除できない（エントリーが残っている間）',
  pg_temp.err($$update public.entry_profile_history set new_value = 'x' where project_id='zz-t'$$) like '%append-only%'
  and pg_temp.err($$delete from public.entry_profile_history where project_id='zz-t'$$) like '%append-only%');
delete from public.entries where project_id='zz-t' and entry_number=9001;
select pg_temp.chk('DB-30 エントリーそのものを消すと、その記録も消える',
  (select count(*) from public.entry_profile_history where project_id='zz-t') = 0);
insert into public.projects(id, name, rsa_public_key, rsa_private_key_encrypted, created_by)
  values ('zz-d', 'x', '{}'::jsonb, 'enc', 'a0000000-0000-4000-8000-000000000001');
insert into public.entries(project_id, entry_number, encrypted_pii, email_hash_v2, disclosure_password_hash_v2, entry_name, affiliation)
  values ('zz-d', 1, 'enc', 'zz-h-d1', 'zz-d-d1', 'D1', '開成高等学校');
update public.entries set affiliation = '開成高' where project_id = 'zz-d';
select pg_temp.chk('DB-30 大会を消す前は、その大会の記録がある',
  (select count(*) from public.entry_profile_history where project_id='zz-d') = 1);
-- 1 つの文の中は同じ時点のデータを見るので、消す文と数える文は分ける
select pg_temp.chk('DB-30 記録があっても、大会の削除は止まらない',
  pg_temp.err($$delete from public.projects where id = 'zz-d'$$) = 'OK',
  pg_temp.err($$delete from public.projects where id = 'zz-d'$$));
select pg_temp.chk('DB-30 大会そのものを消すと、記録も消える',
  (select count(*) from public.entry_profile_history where project_id='zz-d') = 0);

-- ===== DB-25 画面(anon / authenticated)に、使わない強い権限を付けない =====
select pg_temp.chk('DB-25 anon / authenticated に、TRUNCATE・REFERENCES・TRIGGER が付いた表がない',
  not exists (select 1 from information_schema.role_table_grants
    where table_schema = 'public' and grantee in ('anon', 'authenticated') and privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER')),
  (select string_agg(grantee || ':' || privilege_type || ':' || table_name, ',') from information_schema.role_table_grants
    where table_schema = 'public' and grantee in ('anon', 'authenticated') and privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER')));

select name, ok, detail from tr;
rollback;

