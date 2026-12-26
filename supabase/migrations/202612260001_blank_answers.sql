-- 空欄の答案を、通常の採点から外し、最後の問題の後の「空欄」でまとめて採点する。
--
-- しくみ:
--   * 答案の読み込み時に、画面(js/blank_detector.js)が空欄と判定した解答欄を answer_pages.cells.blankCells に保存する。
--     印のない答案(この変更より前に読み込んだもの)は、空欄なしとして、これまでどおり採点する。
--   * 「空欄」の採点枠は、question_scorers に「問題数 + 1」番として入れる。必要人数・満員・解放は、通常の問題と同じ。
--   * 判定(score_votes)と確定(final_results)は、元の問題番号で保存する。順位・CSV・成績照会は変えない。
--   * 「空欄」を必要人数が完了すると、一致した答案は確定し、割れたもの・保留は、要確認に出る。
--   * 「空欄」の採点が終わるまで、空欄を含む問題は「完了」にならない(CSV・成績照会の公開も止まる)。

-- 解答欄が空欄と判定されているか
create or replace function public.is_blank_cell(p_cells jsonb, p_question_number integer)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(p_cells #> '{blankCells,questions}' ? ('q' || p_question_number::text), false);
$$;
revoke all on function public.is_blank_cell(jsonb, integer) from public, anon;
grant execute on function public.is_blank_cell(jsonb, integer) to authenticated, service_role;

-- 大会の、空欄と判定された解答欄の一覧(呼んだ人が読める答案だけ = RLS に従う)
create or replace function public.blank_cell_rows(p_project_id text)
returns table (entry_id uuid, question_number integer)
language sql
stable
set search_path = public
as $$
  select distinct ap.entry_id, x.q
  from public.answer_pages ap
  join public.projects p on p.id = ap.project_id
  cross join lateral jsonb_array_elements_text(
    case when jsonb_typeof(ap.cells #> '{blankCells,questions}') = 'array'
      then ap.cells #> '{blankCells,questions}' else '[]'::jsonb end
  ) as k(key)
  cross join lateral (select substring(k.key from '^q([0-9]{1,4})$')::integer as q) x
  where ap.project_id = p_project_id
    and x.q between 1 and p.question_count;
$$;
revoke all on function public.blank_cell_rows(text) from public, anon;
grant execute on function public.blank_cell_rows(text) to authenticated;

-- その答案を判定する採点枠の番号(空欄なら「問題数 + 1」)。内部の関数
create or replace function public.scoring_slot(p_project_id text, p_question_number integer, p_entry_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select p.question_count + 1
      from public.answer_pages ap
      join public.projects p on p.id = ap.project_id
      where ap.project_id = p_project_id
        and ap.entry_id = p_entry_id
        and p_question_number between 1 and p.question_count
        and public.is_blank_cell(ap.cells, p_question_number)
    ),
    p_question_number
  );
$$;
revoke all on function public.scoring_slot(text, integer, uuid) from public, anon, authenticated;

-- 返す列(is_blank)が増えるので、作り直す
drop function if exists public.list_question_answer_cards(text, integer);
create or replace function public.list_question_answer_cards(
  p_project_id text,
  p_question_number integer
)
returns table (
  entry_id uuid,
  entry_number integer,
  affiliation text,
  grade text,
  storage_path text,
  page_width numeric,
  cell_region jsonb,
  cell_status text,
  cell_path text,
  cell_generation_version text,
  is_blank boolean
)
language sql
stable
set search_path = public
as $$
  select
    ap.entry_id,
    e.entry_number,
    e.affiliation,
    e.grade,
    ap.storage_path,
    nullif(ap.cells->>'pageWidth', '')::numeric as page_width,
    ap.cells->'regions'->('q' || p_question_number::text) as cell_region,
    case
      when ap.cells #>> array['cellGeneration', 'version'] = 'answer-cell-v1'
       and ap.cells #>> array['cellGeneration', 'questions', 'q' || p_question_number::text] = 'ready'
        then 'ready'
      else null
    end as cell_status,
    case
      when ap.cells #>> array['cellGeneration', 'version'] = 'answer-cell-v1'
       and ap.cells #>> array['cellGeneration', 'questions', 'q' || p_question_number::text] = 'ready'
        then p_project_id || '/' || e.entry_number::text || '/q' || p_question_number::text || '.webp'
      else null
    end as cell_path,
    ap.cells #>> array['cellGeneration', 'version'] as cell_generation_version,
    public.is_blank_cell(ap.cells, p_question_number) as is_blank
  from public.answer_pages ap
  join public.entries e on e.id = ap.entry_id
  where ap.project_id = p_project_id
    and e.project_id = p_project_id
    and (e.checked_in = true or e.status in ('registered', 'late'))
  order by e.entry_number asc;
$$;

revoke all on function public.list_question_answer_cards(text, integer) from public, anon;
grant execute on function public.list_question_answer_cards(text, integer) to authenticated;

create or replace function public.list_score_conflicts(
  p_project_id text
)
returns table (
  question_number integer,
  entry_id uuid,
  entry_number integer,
  affiliation text,
  grade text,
  storage_path text,
  page_width numeric,
  cell_region jsonb,
  cell_status text,
  cell_path text,
  cell_generation_version text,
  model_answer text,
  model_alt_answers text[],
  final_result text,
  votes jsonb
)
language sql
stable
set search_path = public
as $$
  with project_settings as (
    select p.required_scorers, p.question_count
    from public.projects p
    where p.id = p_project_id
      and public.has_project_role(p.id, array['owner', 'admin'])
  ),
  completed_questions as (
    select qs.question_number
    from public.question_scorers qs
    where qs.project_id = p_project_id
      and qs.completed_at is not null
    group by qs.question_number
    having count(*) >= (select required_scorers from project_settings)
  ),
  blanks as materialized (
    select b.entry_id, b.question_number
    from public.blank_cell_rows(p_project_id) b
  ),
  -- 判定の済んだ答案。通常の答案は、その問題の採点の完了で、空欄の答案は「空欄」の採点の完了で決まる
  scored_cells as (
    select cq.question_number, ap.entry_id
    from completed_questions cq
    cross join project_settings ps
    join public.answer_pages ap on ap.project_id = p_project_id
    where cq.question_number <= ps.question_count
      and not exists (
        select 1 from blanks b
        where b.entry_id = ap.entry_id and b.question_number = cq.question_number
      )
    union all
    select b.question_number, b.entry_id
    from blanks b
    where exists (
      select 1 from completed_questions cq cross join project_settings ps
      where cq.question_number = ps.question_count + 1
    )
  )
  select
    cq.question_number,
    ap.entry_id,
    e.entry_number,
    e.affiliation,
    e.grade,
    ap.storage_path,
    nullif(ap.cells->>'pageWidth', '')::numeric as page_width,
    ap.cells->'regions'->('q' || cq.question_number::text) as cell_region,
    case
      when ap.cells #>> array['cellGeneration', 'version'] = 'answer-cell-v1'
       and ap.cells #>> array['cellGeneration', 'questions', 'q' || cq.question_number::text] = 'ready'
        then 'ready'
      else null
    end as cell_status,
    case
      when ap.cells #>> array['cellGeneration', 'version'] = 'answer-cell-v1'
       and ap.cells #>> array['cellGeneration', 'questions', 'q' || cq.question_number::text] = 'ready'
        then p_project_id || '/' || e.entry_number::text || '/q' || cq.question_number::text || '.webp'
      else null
    end as cell_path,
    ap.cells #>> array['cellGeneration', 'version'] as cell_generation_version,
    ma.answer as model_answer,
    coalesce(ma.alt_answers, '{}') as model_alt_answers,
    fr.result as final_result,
    vc.votes
  from scored_cells cq
  cross join project_settings ps
  join public.answer_pages ap
    on ap.project_id = p_project_id
   and ap.entry_id = cq.entry_id
  join public.entries e
    on e.id = ap.entry_id
   and e.project_id = p_project_id
   and (e.checked_in = true or e.status in ('registered', 'late'))
  left join public.model_answers ma
    on ma.project_id = p_project_id
   and ma.question_number = cq.question_number
  left join public.final_results fr
    on fr.project_id = p_project_id
   and fr.question_number = cq.question_number
   and fr.entry_id = ap.entry_id
  left join lateral (
    select
      count(*) filter (where sv.result = 'correct') as corrects,
      count(*) filter (where sv.result = 'wrong') as wrongs,
      coalesce(
        jsonb_agg(
          jsonb_build_object(
            'scorer_member_id', sv.scorer_member_id,
            'result', sv.result
          )
          order by sv.scorer_member_id
        ) filter (where sv.id is not null),
        '[]'::jsonb
      ) as votes
    from public.score_votes sv
    where sv.project_id = p_project_id
      and sv.question_number = cq.question_number
      and sv.entry_id = ap.entry_id
  ) vc on true
  -- 判定が割れた答案と、一致していても確定していない答案(読み込み直しで空欄の印が変わったときなど。放置すると0点になる)
  where fr.entry_id is null
     or (coalesce(vc.corrects, 0) < ps.required_scorers and coalesce(vc.wrongs, 0) < ps.required_scorers)
  order by cq.question_number asc, e.entry_number asc;
$$;

create or replace function public.complete_question_scoring(
  p_project_id text,
  p_question_number integer
)
returns table(completed boolean, finalized_count integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member_id uuid := public.current_member_id(p_project_id);
  v_required integer;
  v_question_count integer;
  v_is_blank_slot boolean;
  v_completed_count integer;
  v_finalized integer := 0;
  v_entry record;
  v_correct_count integer;
  v_wrong_count integer;
  v_result text;
begin
  if v_member_id is null or not public.has_project_role(p_project_id, array['owner', 'admin', 'scorer']) then
    raise exception 'Forbidden';
  end if;

  -- 最後の2人が同時に完了すると、お互いの完了が見えず、どちらも確定しない。1人ずつ処理する(join_question_scorer と同じ鍵)
  perform pg_advisory_xact_lock(hashtext(p_project_id), p_question_number);

  update public.question_scorers
    set completed_at = now()
    where project_id = p_project_id
      and question_number = p_question_number
      and scorer_member_id = v_member_id;

  select required_scorers, question_count into v_required, v_question_count
  from public.projects
  where id = p_project_id;

  v_is_blank_slot := p_question_number = v_question_count + 1;

  select count(*) into v_completed_count
  from public.question_scorers qs
  where qs.project_id = p_project_id
    and qs.question_number = p_question_number
    and qs.completed_at is not null;

  if v_completed_count < v_required then
    return query select true, 0;
    return;
  end if;

  for v_entry in
    -- 通常の問題では、空欄の答案を確定しない。「空欄」では、空欄の答案を、元の問題番号で確定する
    select e.id, p_question_number as question_number
    from public.entries e
    where not v_is_blank_slot
      and e.project_id = p_project_id
      and (e.checked_in = true or e.status in ('registered', 'late'))
      and not exists (
        select 1 from public.blank_cell_rows(p_project_id) b
        where b.entry_id = e.id and b.question_number = p_question_number
      )
    union all
    select e.id, b.question_number
    from public.blank_cell_rows(p_project_id) b
    join public.entries e on e.id = b.entry_id
    where v_is_blank_slot
      and e.project_id = p_project_id
      and (e.checked_in = true or e.status in ('registered', 'late'))
  loop
    select
      count(*) filter (where sv.result = 'correct'),
      count(*) filter (where sv.result = 'wrong')
    into v_correct_count, v_wrong_count
    from public.score_votes sv
    where sv.project_id = p_project_id
      and sv.question_number = v_entry.question_number
      and sv.entry_id = v_entry.id;

    v_result := null;
    if v_correct_count >= v_required then
      v_result := 'correct';
    elsif v_wrong_count >= v_required then
      v_result := 'wrong';
    end if;

    if v_result is not null then
      insert into public.final_results(project_id, question_number, entry_id, result, decided_by)
      values (p_project_id, v_entry.question_number, v_entry.id, v_result, v_member_id)
      on conflict (project_id, question_number, entry_id) do nothing;
      if found then
        v_finalized := v_finalized + 1;
        insert into public.score_events(project_id, question_number, entry_id, actor_member_id, event_type, new_result)
        values (p_project_id, v_entry.question_number, v_entry.id, v_member_id, 'finalized', v_result);
      end if;
    end if;
  end loop;

  return query select true, v_finalized;
end;
$$;

create or replace function public.set_score_vote(
  p_project_id text,
  p_question_number integer,
  p_entry_id uuid,
  p_result text
)
returns table(id uuid, project_id text, question_number integer, entry_id uuid, scorer_member_id uuid, result text)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_member_id uuid := public.current_member_id(p_project_id);
  v_vote public.score_votes%rowtype;
  v_slot integer;
begin
  if p_result not in ('correct', 'wrong', 'hold') then
    raise exception 'Invalid result';
  end if;
  if v_member_id is null or not public.has_project_role(p_project_id, array['owner', 'admin', 'scorer']) then
    raise exception 'Forbidden';
  end if;
  -- 空欄の答案は、元の問題ではなく「空欄」の採点枠で判定する
  v_slot := public.scoring_slot(p_project_id, p_question_number, p_entry_id);
  if not exists (
    select 1 from public.question_scorers qs
    where qs.project_id = p_project_id
      and qs.question_number = v_slot
      and qs.scorer_member_id = v_member_id
  ) then
    perform public.join_question_scorer(p_project_id, v_slot);
  end if;
  if not exists (
    select 1 from public.entries e
    where e.id = p_entry_id
      and e.project_id = p_project_id
  ) then
    raise exception 'Entry not found';
  end if;
  -- 採点を完了した人は、その問題の判定を変えられない。
  -- 完了のあとで変えると、確定(final_results)が追従せず、正解なのに確定が作られない・古い確定が残る、が起きる。
  -- 間違いに気づいたときは、管理者が「要確認」(resolve_score_conflict)で最終判定を決める。
  if exists (
    select 1 from public.question_scorers qs
    where qs.project_id = p_project_id
      and qs.question_number = v_slot
      and qs.scorer_member_id = v_member_id
      and qs.completed_at is not null
  ) then
    raise exception '採点を完了した問題の判定は変更できません。間違いに気づいたときは、管理者に「要確認」で最終判定を決めてもらってください。';
  end if;
  -- 採点の対象は、受付済みの人と、エントリーが有効な人(キャンセル済み・キャンセル待ちの人の答案には判定を付けない)
  if not exists (
    select 1 from public.entries e
    where e.id = p_entry_id
      and e.project_id = p_project_id
      and (e.checked_in = true or e.status in ('registered', 'late'))
  ) then
    raise exception 'キャンセル済み・キャンセル待ちの参加者の答案は採点できません。';
  end if;

  insert into public.score_votes(project_id, question_number, entry_id, scorer_member_id, result)
  values (p_project_id, p_question_number, p_entry_id, v_member_id, p_result)
  on conflict (project_id, question_number, entry_id, scorer_member_id) do update
    set result = excluded.result,
        updated_at = now()
  returning * into v_vote;

  insert into public.score_events(project_id, question_number, entry_id, actor_member_id, event_type, new_result)
  values (p_project_id, p_question_number, p_entry_id, v_member_id, 'vote_changed', p_result);

  return query select v_vote.id, v_vote.project_id, v_vote.question_number, v_vote.entry_id, v_vote.scorer_member_id, v_vote.result;
end;
$$;

create or replace function public.release_question_scorer(
  p_project_id text,
  p_question_number integer,
  p_scorer_member_id uuid
)
returns table(released boolean, deleted_votes integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.current_member_id(p_project_id);
  v_row public.question_scorers%rowtype;
  v_deleted integer := 0;
begin
  if v_actor is null or not public.has_project_role(p_project_id, array['owner', 'admin', 'scorer']) then
    raise exception 'この操作を行う権限がありません。';
  end if;

  select qs.* into v_row
    from public.question_scorers qs
    where qs.project_id = p_project_id
      and qs.question_number = p_question_number
      and qs.scorer_member_id = p_scorer_member_id
    for update;
  if not found then
    raise exception '解放できる枠が見つかりません。すでに解放されているか、画面が古い可能性があります。';
  end if;
  if v_row.completed_at is not null then
    raise exception '採点を完了した枠は解放できません。';
  end if;

  -- 空欄の答案への判定は「空欄」の枠のもの。通常の問題の枠の解放では消さず、「空欄」の枠の解放で消す
  if p_question_number = (select p.question_count + 1 from public.projects p where p.id = p_project_id) then
    delete from public.score_votes sv
      using public.blank_cell_rows(p_project_id) b
      where sv.project_id = p_project_id
        and sv.question_number = b.question_number
        and sv.entry_id = b.entry_id
        and sv.scorer_member_id = p_scorer_member_id;
  else
    delete from public.score_votes sv
      where sv.project_id = p_project_id
        and sv.question_number = p_question_number
        and sv.scorer_member_id = p_scorer_member_id
        and not exists (
          select 1 from public.blank_cell_rows(p_project_id) b
          where b.entry_id = sv.entry_id and b.question_number = sv.question_number
        );
  end if;
  get diagnostics v_deleted = row_count;

  delete from public.question_scorers qs
    where qs.project_id = p_project_id
      and qs.question_number = p_question_number
      and qs.scorer_member_id = p_scorer_member_id;

  insert into public.audit_logs(project_id, actor_user_id, actor_member_id, action, target_table, target_id, before_data, after_data)
  values (
    p_project_id,
    auth.uid(),
    v_actor,
    'question_slot.release',
    'question_scorers',
    p_question_number::text || ':' || p_scorer_member_id::text,
    jsonb_build_object('question_number', p_question_number, 'scorer_member_id', p_scorer_member_id, 'deleted_votes', v_deleted),
    null
  );

  return query select true, v_deleted;
end;
$$;

create or replace function public.guard_scoring_settings()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.question_count is distinct from old.question_count
     and exists (select 1 from public.answer_pages ap where ap.project_id = old.id) then
    raise exception '答案が読み込まれているため、問題数は変えられません。先に「答案と採点を消す」を実行してください。'
      using errcode = 'P0001';
  end if;
  if new.required_scorers is distinct from old.required_scorers
     and exists (select 1 from public.question_scorers qs where qs.project_id = old.id) then
    raise exception '採点が始まっているため、問題あたりの採点者数は変えられません。先に「答案と採点を消す」を実行してください。'
      using errcode = 'P0001';
  end if;
  -- 「空欄」の採点枠は「問題数 + 1」番に入っている。残ったまま問題数を変えると、普通の問題の枠に化ける
  if new.question_count is distinct from old.question_count
     and exists (select 1 from public.question_scorers qs where qs.project_id = old.id and qs.question_number > old.question_count) then
    raise exception '「空欄」の採点が始まっているため、問題数は変えられません。先に「答案と採点を消す」を実行してください。'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- 元の問題ごとの、空欄の件数と、自分が判定した件数。空欄のない問題は返さない
create or replace function public.list_blank_summary(p_project_id text)
returns table (question_number integer, blank_count integer, my_voted integer)
language sql
stable
security definer
set search_path = public
as $$
  select b.question_number, count(*)::integer, count(sv.id)::integer
  from public.blank_cell_rows(p_project_id) b
  join public.entries e
    on e.id = b.entry_id
   and e.project_id = p_project_id
   and (e.checked_in = true or e.status in ('registered', 'late'))
  left join public.score_votes sv
    on sv.project_id = p_project_id
   and sv.question_number = b.question_number
   and sv.entry_id = b.entry_id
   and sv.scorer_member_id = public.current_member_id(p_project_id)
  where public.has_project_role(p_project_id, array['owner', 'admin', 'scorer'])
  group by b.question_number
  order by b.question_number;
$$;
revoke all on function public.list_blank_summary(text) from public, anon;
grant execute on function public.list_blank_summary(text) to authenticated;

-- 画面に出ていた空欄のうち、自分がまだ判定していないものに、まとめて × を付ける。すでに付けた判定は変えない
create or replace function public.set_blank_votes_wrong(
  p_project_id text,
  p_question_number integer,
  p_entry_ids uuid[]
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member_id uuid := public.current_member_id(p_project_id);
  v_completed_at timestamptz;
  v_count integer;
begin
  if v_member_id is null or not public.has_project_role(p_project_id, array['owner', 'admin', 'scorer']) then
    raise exception 'Forbidden';
  end if;

  select qs.completed_at into v_completed_at
  from public.question_scorers qs
  join public.projects p on p.id = qs.project_id
  where qs.project_id = p_project_id
    and qs.question_number = p.question_count + 1
    and qs.scorer_member_id = v_member_id;
  if not found then
    raise exception '「空欄」の採点に入っていません。採点ボードから入り直してください。';
  end if;
  if v_completed_at is not null then
    raise exception '採点を完了した問題の判定は変更できません。間違いに気づいたときは、管理者に「要確認」で最終判定を決めてもらってください。';
  end if;

  with inserted as (
    insert into public.score_votes(project_id, question_number, entry_id, scorer_member_id, result)
    select p_project_id, b.question_number, b.entry_id, v_member_id, 'wrong'
    from public.blank_cell_rows(p_project_id) b
    join public.entries e
      on e.id = b.entry_id
     and e.project_id = p_project_id
     and (e.checked_in = true or e.status in ('registered', 'late'))
    where b.question_number = p_question_number
      and b.entry_id = any(p_entry_ids)
    on conflict (project_id, question_number, entry_id, scorer_member_id) do nothing
    returning entry_id
  ),
  logged as (
    insert into public.score_events(project_id, question_number, entry_id, actor_member_id, event_type, new_result)
    select p_project_id, p_question_number, i.entry_id, v_member_id, 'vote_changed', 'wrong'
    from inserted i
    returning 1
  )
  select count(*)::integer into v_count from logged;
  return v_count;
end;
$$;
revoke all on function public.set_blank_votes_wrong(text, integer, uuid[]) from public, anon;
grant execute on function public.set_blank_votes_wrong(text, integer, uuid[]) to authenticated;

-- 問題ごとの「完了しているか」。返す列(unresolved_blanks)が増えるので、作り直す。
-- scoring_confirmation(成績照会)は、この関数の confirmed をそのまま使うので、変えなくてよい
drop function if exists public.list_question_confirmation(text);
drop function if exists public.question_confirmation_rows(text);
create or replace function public.question_confirmation_rows(p_project_id text)
returns table (
  question_number integer,
  required_scorers integer,
  joined_scorers integer,
  completed_scorers integer,
  unresolved_conflicts integer,
  unresolved_blanks integer,
  confirmed boolean
)
language sql
stable
security definer
set search_path = public
as $$
  with p as (
    select pr.question_count, pr.required_scorers
    from public.projects pr
    where pr.id = p_project_id
  ),
  qs as (
    select g.q as question_number from p, generate_series(1, p.question_count) as g(q)
  ),
  slot as (
    select s.question_number,
           count(*)::integer as joined,
           (count(*) filter (where s.completed_at is not null))::integer as done
    from public.question_scorers s
    where s.project_id = p_project_id
    group by s.question_number
  ),
  blanks as materialized (
    select b.entry_id, b.question_number
    from public.blank_cell_rows(p_project_id) b
  ),
  blank_slot as (
    -- 「空欄」(問題数 + 1 番の枠)の採点が、必要人数ぶん完了したか
    select coalesce((select s.done from slot s where s.question_number = p.question_count + 1), 0) >= p.required_scorers as done
    from p
  ),
  scored_cells as (
    select sl.question_number, ap.entry_id
    from slot sl
    cross join p
    join public.answer_pages ap on ap.project_id = p_project_id
    where sl.done >= p.required_scorers
      and sl.question_number <= p.question_count
      and not exists (
        select 1 from blanks b
        where b.entry_id = ap.entry_id and b.question_number = sl.question_number
      )
    union all
    select b.question_number, b.entry_id
    from blanks b
    where (select done from blank_slot)
  ),
  waiting_blanks as (
    -- 「空欄」の採点が終わっておらず、確定結果もない空欄。集計では × として扱われる
    select b.question_number, count(*)::integer as n
    from blanks b
    join public.entries e
      on e.id = b.entry_id and e.project_id = p_project_id and (e.checked_in = true or e.status in ('registered', 'late'))
    left join public.final_results fr
      on fr.project_id = p_project_id and fr.question_number = b.question_number and fr.entry_id = b.entry_id
    where not (select done from blank_slot)
      and fr.entry_id is null
    group by b.question_number
  ),
  unresolved as (
    -- list_score_conflicts と同じ定義: 採点が完了した問題(空欄の答案は「空欄」の採点)で、採点の対象(受付済み、またはエントリーが有効)で答案があり、
    -- 確定結果がない答案(判定が一致していても、確定していなければ0点になるので、完了にしない)
    select sl.question_number, count(*)::integer as n
    from scored_cells sl
    cross join p
    join public.answer_pages ap on ap.project_id = p_project_id and ap.entry_id = sl.entry_id
    join public.entries e
      on e.id = ap.entry_id and e.project_id = p_project_id and (e.checked_in = true or e.status in ('registered', 'late'))
    left join public.final_results fr
      on fr.project_id = p_project_id and fr.question_number = sl.question_number and fr.entry_id = ap.entry_id
    where fr.entry_id is null
    group by sl.question_number
  )
  select
    qs.question_number,
    p.required_scorers,
    coalesce(sl.joined, 0),
    coalesce(sl.done, 0),
    coalesce(u.n, 0),
    coalesce(wb.n, 0),
    coalesce(sl.done, 0) >= p.required_scorers and coalesce(u.n, 0) = 0 and coalesce(wb.n, 0) = 0
  from qs
  cross join p
  left join slot sl on sl.question_number = qs.question_number
  left join unresolved u on u.question_number = qs.question_number
  left join waiting_blanks wb on wb.question_number = qs.question_number
  order by qs.question_number;
$$;

revoke all on function public.question_confirmation_rows(text) from public, anon, authenticated;

create or replace function public.list_question_confirmation(p_project_id text)
returns table (
  question_number integer,
  required_scorers integer,
  joined_scorers integer,
  completed_scorers integer,
  unresolved_conflicts integer,
  unresolved_blanks integer,
  confirmed boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select r.*
  from public.question_confirmation_rows(p_project_id) r
  where public.has_project_role(p_project_id, array['owner', 'admin']);
$$;
revoke all on function public.list_question_confirmation(text) from public, anon;
grant execute on function public.list_question_confirmation(text) to authenticated;

notify pgrst, 'reload schema';
