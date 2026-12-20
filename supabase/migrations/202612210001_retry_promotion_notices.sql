-- 繰り上げ通知の送り直し(2026-12-21)。
--
-- 宛先を読めなかったなどで送れなかった繰り上げ通知(waitlist_promotion_notice = 'failed')を、
-- 運営(所有者・管理者)が「送信待ち」に戻す。送信そのものは、これまでどおり send-email の
-- process_promotions が、宛先をサーバーで復号して行う(管理画面は宛先を扱わない)。
-- 対象は、今もエントリー済み・遅刻の人だけ(キャンセルした人には送らない)。

create or replace function public.retry_promotion_notices(p_project_id text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if not public.has_project_role(p_project_id, array['owner', 'admin']) then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  update public.entries
  set waitlist_promotion_notice = 'pending'
  where project_id = p_project_id
    and waitlist_promotion_notice = 'failed'
    and status in ('registered', 'late');
  get diagnostics v_count = row_count;

  if v_count > 0 then
    insert into public.audit_logs(project_id, actor_user_id, actor_kind, action, target_table, target_id, after_data)
    values (p_project_id, auth.uid(), 'staff', 'promotion_notices_retried', 'entries', p_project_id,
            jsonb_build_object('count', v_count));
  end if;

  return v_count;
end;
$$;

revoke all on function public.retry_promotion_notices(text) from public, anon;
grant execute on function public.retry_promotion_notices(text) to authenticated;
