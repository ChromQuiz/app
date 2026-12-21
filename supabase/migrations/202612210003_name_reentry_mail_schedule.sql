-- 氏名・フリガナの入れ直しのお願いのメールを、決めた時刻に自動で送る(2026-12-21)。
--
-- 1. projects.name_reentry_mail_at: この時刻を過ぎたら、定期実行(5 分おきに send-email を呼ぶ Cloudflare Worker)が、
--    まだ入れ直していない・まだ送っていない人に送る。送り終えたら null に戻す(何度も送らない)。
--    ブラウザ(anon / authenticated)からは書き換えられない(今は運営が SQL で入れる。画面はまだない)。
-- 2. cron_heartbeats: 定期実行が動いているかを確かめるための、最後に動いた時刻。service_role だけが読み書きする。

alter table public.projects
  add column if not exists name_reentry_mail_at timestamptz;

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
    if new.name_reentry_mail_at is distinct from old.name_reentry_mail_at then
      raise exception 'メールの送信予定は、画面から直接は変えられません。' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create table if not exists public.cron_heartbeats (
  name text primary key,
  last_run_at timestamptz not null default now()
);

alter table public.cron_heartbeats enable row level security;
revoke all on table public.cron_heartbeats from public, anon, authenticated;
grant select, insert, update on table public.cron_heartbeats to service_role;
