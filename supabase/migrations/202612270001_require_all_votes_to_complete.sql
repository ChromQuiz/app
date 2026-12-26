-- 通常の問題でも、自分がまだ判定していない答案が残っていたら、採点を完了にしない。
--
-- これまでは、採点画面だけが未採点を確かめていた。画面の不具合(読み込み中の連打)や、開いている間に答案が増えた・枠が解放されたときに、
-- 未採点のまま完了になり、判定の足りない答案が「要確認」に出ていた。「空欄」のカードには、同じ確認がすでにある。
-- ほかの処理は 202612260002_blank_reviews.sql の定義と同じ。引数と返す列も同じなので、権限は保たれる。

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

  -- 通常の問題: 採点画面に出る答案(list_question_answer_cards の、空欄を除いたもの)に、自分の判定がないまま終えない。
  -- すでに完了している人は、判定を足せないので、確かめない
  if p_question_number <= (select p.question_count from public.projects p where p.id = p_project_id)
     and not exists (
       select 1 from public.question_scorers qs
       where qs.project_id = p_project_id
         and qs.question_number = p_question_number
         and qs.scorer_member_id = v_member_id
         and qs.completed_at is not null
     )
     and exists (
       select 1
       from public.answer_pages ap
       join public.entries e
         on e.id = ap.entry_id and e.project_id = p_project_id and (e.checked_in = true or e.status in ('registered', 'late'))
       where ap.project_id = p_project_id
         and not public.is_blank_cell(ap.cells, p_question_number)
         and not exists (
           select 1 from public.score_votes sv
           where sv.project_id = p_project_id
             and sv.question_number = p_question_number
             and sv.entry_id = ap.entry_id
             and sv.scorer_member_id = v_member_id
         )
     ) then
    raise exception 'まだ採点していない答案があります。採点ボードから、この問題を開き直してください。';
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

notify pgrst, 'reload schema';
