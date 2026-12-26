-- 「空欄」のページ(管理者だけ)と、最後の問題の後の「空欄」のカード(採点者)を分ける。
--
-- しくみ:
--   * 空欄と判定された答案は、まず「空欄」のページ(blank.html)に出る。管理者が、空欄かどうかだけを、問題ごとに見分ける。
--     空欄は × で確定し、書いてあるものは「空欄」のカードへ送る。結果は blank_reviews に残す。
--   * 「空欄」のカード(「問題数 + 1」番の枠)には、送られた答案だけが入る。通常の問題と同じ必要人数で採点する。
--   * どちらかが残っている間は、その問題は「完了」にならない。
--   * カードの採点を終えた人がいるあとに、新しく答案を送ったら、その人の完了を取り消して、増えた分を採点してもらう。

create table public.blank_reviews (
  project_id text not null references public.projects(id) on delete cascade,
  question_number integer not null check (question_number > 0),
  entry_id uuid not null,
  is_blank boolean not null,
  decided_by uuid references public.project_members(id) on delete set null,
  decided_at timestamptz not null default now(),
  primary key (project_id, question_number, entry_id),
  -- 答案を消すと(選択削除・「答案と採点を消す」)、いっしょに消える
  foreign key (project_id, entry_id) references public.answer_pages(project_id, entry_id) on delete cascade
);
create index blank_reviews_entry_idx on public.blank_reviews(project_id, entry_id);
alter table public.blank_reviews enable row level security;
revoke all on public.blank_reviews from public, anon, authenticated;
grant select on public.blank_reviews to authenticated;
-- 書き込みは review_blanks だけ(画面から直接は書けない)
create policy blank_reviews_select_scorer
on public.blank_reviews for select
to authenticated
using (public.has_project_role(project_id, array['owner', 'admin', 'scorer']));

-- 空欄と判定されたが、管理者が「書いてある」として「空欄」のカードへ送った答案(呼んだ人が読めるものだけ = RLS に従う)
create or replace function public.sent_blank_rows(p_project_id text)
returns table (entry_id uuid, question_number integer)
language sql
stable
set search_path = public
as $$
  select b.entry_id, b.question_number
  from public.blank_cell_rows(p_project_id) b
  join public.blank_reviews br
    on br.project_id = p_project_id
   and br.question_number = b.question_number
   and br.entry_id = b.entry_id
  where not br.is_blank;
$$;
revoke all on function public.sent_blank_rows(text) from public, anon;
grant execute on function public.sent_blank_rows(text) to authenticated;

-- その答案を判定する採点枠の番号(送られた答案なら「問題数 + 1」。空欄のままなら 0 = 採点しない)。内部の関数
create or replace function public.scoring_slot(p_project_id text, p_question_number integer, p_entry_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select case when exists (
        select 1 from public.blank_reviews br
        where br.project_id = p_project_id
          and br.question_number = p_question_number
          and br.entry_id = p_entry_id
          and not br.is_blank
      ) then p.question_count + 1 else 0 end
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

-- 「空欄」のページの一覧。空欄と判定された答案を、模範解答つきで返す(管理者だけ)。
-- is_blank は、未確認なら null、空欄なら true、採点に送ったものは false。
-- すでに採点で確定している答案(採点のあとで読み込み直したもの)は、確認が要らないので出さない
create or replace function public.list_blank_reviews(p_project_id text)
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
  is_blank boolean
)
language sql
stable
set search_path = public
as $$
  select
    b.question_number,
    b.entry_id,
    e.entry_number,
    e.affiliation,
    e.grade,
    ap.storage_path,
    nullif(ap.cells->>'pageWidth', '')::numeric as page_width,
    ap.cells->'regions'->('q' || b.question_number::text) as cell_region,
    case
      when ap.cells #>> array['cellGeneration', 'version'] = 'answer-cell-v1'
       and ap.cells #>> array['cellGeneration', 'questions', 'q' || b.question_number::text] = 'ready'
        then 'ready'
      else null
    end as cell_status,
    case
      when ap.cells #>> array['cellGeneration', 'version'] = 'answer-cell-v1'
       and ap.cells #>> array['cellGeneration', 'questions', 'q' || b.question_number::text] = 'ready'
        then p_project_id || '/' || e.entry_number::text || '/q' || b.question_number::text || '.webp'
      else null
    end as cell_path,
    ap.cells #>> array['cellGeneration', 'version'] as cell_generation_version,
    ma.answer as model_answer,
    coalesce(ma.alt_answers, '{}') as model_alt_answers,
    br.is_blank
  from public.blank_cell_rows(p_project_id) b
  join public.answer_pages ap
    on ap.project_id = p_project_id
   and ap.entry_id = b.entry_id
  join public.entries e
    on e.id = b.entry_id
   and e.project_id = p_project_id
   and (e.checked_in = true or e.status in ('registered', 'late'))
  left join public.model_answers ma
    on ma.project_id = p_project_id
   and ma.question_number = b.question_number
  left join public.blank_reviews br
    on br.project_id = p_project_id
   and br.question_number = b.question_number
   and br.entry_id = b.entry_id
  left join public.final_results fr
    on fr.project_id = p_project_id
   and fr.question_number = b.question_number
   and fr.entry_id = b.entry_id
  where public.has_project_role(p_project_id, array['owner', 'admin'])
    and (br.entry_id is not null or fr.entry_id is null)
  order by b.question_number asc, e.entry_number asc;
$$;
revoke all on function public.list_blank_reviews(text) from public, anon;
grant execute on function public.list_blank_reviews(text) to authenticated;

-- 1つの問題の空欄を見分けた結果を保存する(管理者だけ)。画面に出ていた答案だけを受け取るので、
-- 開いたあとに増えた空欄を、見ないまま × にすることはない。
--   p_written_entry_ids: 書いてあるもの。「空欄」のカードへ送る。× で確定したあとでも送れる
--   p_blank_entry_ids:   空欄。× で確定する。すでに送ったものは変えない
create or replace function public.review_blanks(
  p_project_id text,
  p_question_number integer,
  p_written_entry_ids uuid[],
  p_blank_entry_ids uuid[]
)
returns table(sent_count integer, blank_count integer)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_member_id uuid := public.current_member_id(p_project_id);
  v_slot integer;
  v_sent integer := 0;
  v_blank integer := 0;
begin
  if v_member_id is null or not public.has_project_role(p_project_id, array['owner', 'admin']) then
    raise exception 'Forbidden';
  end if;
  select p.question_count + 1 into v_slot from public.projects p where p.id = p_project_id;
  -- カードの採点の完了と同時に動くと、送った答案が確定から漏れる。1つずつ処理する(complete_question_scoring と同じ鍵)
  perform pg_advisory_xact_lock(hashtext(p_project_id), v_slot);

  -- いったん空欄として × で確定したものを送るときは、その × を取り消す(管理者が別に決めた結果は変えない)
  with undone as (
    delete from public.final_results fr
    using public.blank_reviews br
    where fr.project_id = p_project_id
      and fr.question_number = p_question_number
      and fr.entry_id = any(p_written_entry_ids)
      and fr.result = 'wrong'
      and fr.decided_kind = 'auto'
      and br.project_id = fr.project_id
      and br.question_number = fr.question_number
      and br.entry_id = fr.entry_id
      and br.is_blank
    returning fr.entry_id
  )
  insert into public.score_events(project_id, question_number, entry_id, actor_member_id, event_type, old_result)
  select p_project_id, p_question_number, u.entry_id, v_member_id, 'final_changed', 'wrong' from undone u;

  insert into public.blank_reviews as br (project_id, question_number, entry_id, is_blank, decided_by)
  select p_project_id, b.question_number, b.entry_id, false, v_member_id
  from public.blank_cell_rows(p_project_id) b
  join public.entries e
    on e.id = b.entry_id and (e.checked_in = true or e.status in ('registered', 'late'))
  where b.question_number = p_question_number
    and b.entry_id = any(p_written_entry_ids)
  on conflict (project_id, question_number, entry_id) do update
    set is_blank = false, decided_by = excluded.decided_by, decided_at = now()
    where br.is_blank;
  get diagnostics v_sent = row_count;

  if v_sent > 0 then
    update public.question_scorers qs
      set completed_at = null
      where qs.project_id = p_project_id
        and qs.question_number = v_slot
        and qs.completed_at is not null;
  end if;

  with confirmed as (
    insert into public.blank_reviews (project_id, question_number, entry_id, is_blank, decided_by)
    select p_project_id, b.question_number, b.entry_id, true, v_member_id
    from public.blank_cell_rows(p_project_id) b
    join public.entries e
      on e.id = b.entry_id and (e.checked_in = true or e.status in ('registered', 'late'))
    where b.question_number = p_question_number
      and b.entry_id = any(p_blank_entry_ids)
      and not (b.entry_id = any(p_written_entry_ids))
    on conflict (project_id, question_number, entry_id) do nothing
    returning entry_id
  ),
  finals as (
    insert into public.final_results(project_id, question_number, entry_id, result, decided_by)
    select p_project_id, p_question_number, c.entry_id, 'wrong', v_member_id from confirmed c
    on conflict (project_id, question_number, entry_id) do nothing
    returning entry_id
  ),
  logged as (
    insert into public.score_events(project_id, question_number, entry_id, actor_member_id, event_type, new_result)
    select p_project_id, p_question_number, f.entry_id, v_member_id, 'finalized', 'wrong' from finals f
    returning 1
  )
  select count(*)::integer into v_blank from confirmed;

  return query select v_sent, v_blank;
end;
$$;
revoke all on function public.review_blanks(text, integer, uuid[], uuid[]) from public, anon;
grant execute on function public.review_blanks(text, integer, uuid[], uuid[]) to authenticated;

-- 答案を読み込み直して、空欄ではなくなった解答欄は、見分けた結果と、空欄としての × を取り消す。
-- 残すと、新しい答案に書いてある答えが、採点されないまま × になる
create or replace function public.clear_stale_blank_reviews()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.final_results fr
  using public.blank_reviews br
  where br.project_id = new.project_id
    and br.entry_id = new.entry_id
    and br.is_blank
    and not public.is_blank_cell(new.cells, br.question_number)
    and fr.project_id = br.project_id
    and fr.question_number = br.question_number
    and fr.entry_id = br.entry_id
    and fr.result = 'wrong'
    and fr.decided_kind = 'auto';
  delete from public.blank_reviews br
  where br.project_id = new.project_id
    and br.entry_id = new.entry_id
    and not public.is_blank_cell(new.cells, br.question_number);
  return new;
end;
$$;
revoke all on function public.clear_stale_blank_reviews() from public, anon, authenticated;
create trigger answer_pages_clear_stale_blank_reviews
after update of cells on public.answer_pages
for each row
when (old.cells -> 'blankCells' is distinct from new.cells -> 'blankCells')
execute function public.clear_stale_blank_reviews();

-- まとめて × を付ける操作は、「空欄」のページ(review_blanks)に移った
drop function if exists public.set_blank_votes_wrong(text, integer, uuid[]);

-- 問題ごとの答案の一覧。blank_sent(「空欄」のカードへ送った)が増えるので、作り直す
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
  is_blank boolean,
  blank_sent boolean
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
    public.is_blank_cell(ap.cells, p_question_number) as is_blank,
    exists (
      select 1 from public.blank_reviews br
      where br.project_id = p_project_id and br.question_number = p_question_number
        and br.entry_id = ap.entry_id and not br.is_blank
    ) as blank_sent
  from public.answer_pages ap
  join public.entries e on e.id = ap.entry_id
  where ap.project_id = p_project_id
    and e.project_id = p_project_id
    and (e.checked_in = true or e.status in ('registered', 'late'))
  order by e.entry_number asc;
$$;
revoke all on function public.list_question_answer_cards(text, integer) from public, anon;
grant execute on function public.list_question_answer_cards(text, integer) to authenticated;

-- ここから下は、202612260001 の関数を、空欄の全部ではなく「送られた答案だけ」を見るように変えたもの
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
  -- 判定の済んだ答案。通常の答案は、その問題の採点の完了で、空欄から送られた答案は「空欄」のカードの採点の完了で決まる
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
    from public.sent_blank_rows(p_project_id) b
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

  -- 「空欄」のカード: 開いたあとに送られた答案を、判定しないまま終えない
  if p_question_number = (select p.question_count + 1 from public.projects p where p.id = p_project_id)
     and exists (
       select 1
       from public.sent_blank_rows(p_project_id) b
       join public.entries e
         on e.id = b.entry_id and (e.checked_in = true or e.status in ('registered', 'late'))
       where not exists (
         select 1 from public.score_votes sv
         where sv.project_id = p_project_id
           and sv.question_number = b.question_number
           and sv.entry_id = b.entry_id
           and sv.scorer_member_id = v_member_id
       )
     ) then
    raise exception '新しく送られた答案があります。採点ボードから「空欄」を開き直してください。';
  end if;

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
    -- 通常の問題では、空欄の答案を確定しない。「空欄」のカードでは、送られた答案を、元の問題番号で確定する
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
    from public.sent_blank_rows(p_project_id) b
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
  -- 空欄から送られた答案は、元の問題ではなく「空欄」のカードの採点枠で判定する
  v_slot := public.scoring_slot(p_project_id, p_question_number, p_entry_id);
  if v_slot = 0 then
    raise exception 'この答案は空欄と判定されています。管理者が「空欄」のページで採点に送ると、判定できます。';
  end if;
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

  -- 空欄から送られた答案への判定は「空欄」のカードの枠のもの。通常の問題の枠の解放では消さず、このカードの枠の解放で消す
  if p_question_number = (select p.question_count + 1 from public.projects p where p.id = p_project_id) then
    delete from public.score_votes sv
      using public.sent_blank_rows(p_project_id) b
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

-- 「空欄」のカードの中身: 元の問題ごとの、送られた答案の件数と、自分が判定した件数。1件もなければ、カードは出ない
create or replace function public.list_blank_summary(p_project_id text)
returns table (question_number integer, blank_count integer, my_voted integer)
language sql
stable
security definer
set search_path = public
as $$
  select b.question_number, count(*)::integer, count(sv.id)::integer
  from public.sent_blank_rows(p_project_id) b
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
  sent as materialized (
    select b.entry_id, b.question_number
    from public.sent_blank_rows(p_project_id) b
  ),
  blank_slot as (
    -- 「空欄」のカード(問題数 + 1 番の枠)の採点が、必要人数ぶん完了したか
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
    from sent b
    where (select done from blank_slot)
  ),
  waiting_blanks as (
    -- 確定結果のない空欄のうち、管理者の確認待ち、または送った先の「空欄」のカードの採点待ち。集計では × として扱われる
    select b.question_number, count(*)::integer as n
    from blanks b
    join public.entries e
      on e.id = b.entry_id and e.project_id = p_project_id and (e.checked_in = true or e.status in ('registered', 'late'))
    left join public.final_results fr
      on fr.project_id = p_project_id and fr.question_number = b.question_number and fr.entry_id = b.entry_id
    where fr.entry_id is null
      and (
        not (select done from blank_slot)
        or not exists (select 1 from sent s where s.entry_id = b.entry_id and s.question_number = b.question_number)
      )
    group by b.question_number
  ),
  unresolved as (
    -- list_score_conflicts と同じ定義: 採点が完了した問題(空欄から送られた答案は「空欄」のカード)で、採点の対象(受付済み、またはエントリーが有効)で答案があり、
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

notify pgrst, 'reload schema';
