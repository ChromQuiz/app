// name_reentry_mail.ts — 氏名・カナの入れ直しのお願いのメールを、まだ入れ直していない人に送る(大会の鍵を作り直した大会)。
//
// 運営(所有者・管理者)が管理画面から頼む。宛先はサーバーが大会の秘密鍵で復号し、メモリにだけ置く(ログに出さない・保存しない)。
// 同じ人に二度送らないよう、email_events に「送信待ち・送信済み」のこのメールがある人は飛ばす(送れなかった人には、もう一度送れる)。
// 1回の呼び出しで送るのは BATCH_LIMIT 件まで。残りは、画面が続けて呼ぶ。

import { createServiceClient } from './supabase.ts';
import { privateKeyMatchesPublic, unwrapPrivateKey } from './project_key.ts';
import { decryptPii } from './pii_decrypt.ts';

type Supabase = ReturnType<typeof createServiceClient>;

export const NAME_REENTRY_TEMPLATE = 'name_reentry_request';
const BATCH_LIMIT = 30;

export type NameReentrySend = (args: {
  projectId: string;
  projectName: string;
  entryId: string;
  entryNumber: number;
  email: string;
  deadline: string | null;
}) => Promise<void>;

// lastEntryNumber: この回で最後に扱った受付番号。画面は、次の回でそれより後ろだけを頼む(送れなかった人で止まらない)
export type NameReentryMailResult = { pending: number; sent: number; failed: number; remaining: number; lastEntryNumber: number | null };

export class NameReentryKeyError extends Error {}

type EntryRow = { id: string; entry_number: number; status: string; encrypted_pii: string | null; pii_key_version: number | null; pii_names_missing: boolean | null };

async function listTargets(supabase: Supabase, projectId: string, projectVersion: number) {
  const { data: entries, error } = await supabase
    .from('entries')
    .select('id, entry_number, status, encrypted_pii, pii_key_version, pii_names_missing')
    .eq('project_id', projectId)
    .neq('status', 'canceled')
    .order('entry_number', { ascending: true });
  if (error) throw error;
  const needing = ((entries || []) as EntryRow[]).filter((row) => row.pii_names_missing === true
    || Number(row.pii_key_version ?? 0) < projectVersion);
  if (!needing.length) return [];

  const { data: events, error: eventsError } = await supabase
    .from('email_events')
    .select('entry_id, status')
    .eq('project_id', projectId)
    .eq('template', NAME_REENTRY_TEMPLATE)
    .in('status', ['queued', 'sent']);
  if (eventsError) throw eventsError;
  const done = new Set((events || []).map((event: { entry_id: string | null }) => String(event.entry_id || '')));
  return needing.filter((row) => !done.has(String(row.id)));
}

export async function processNameReentryRequests(
  supabase: Supabase,
  options: { projectId: string; dryRun?: boolean; afterEntryNumber?: number; send: NameReentrySend },
): Promise<NameReentryMailResult> {
  const { data: project, error: projectError } = await supabase
    .from('projects')
    .select('id, name, rsa_public_key, pii_key_version, waitlist_promotion_period_end')
    .eq('id', options.projectId)
    .single();
  if (projectError || !project) throw new Error('Project not found');
  const projectVersion = Number(project.pii_key_version ?? 1);

  const after = Number.isFinite(options.afterEntryNumber) ? Number(options.afterEntryNumber) : -Infinity;
  const targets = (await listTargets(supabase, options.projectId, projectVersion))
    .filter((row) => Number(row.entry_number) > after);
  const result: NameReentryMailResult = { pending: targets.length, sent: 0, failed: 0, remaining: targets.length, lastEntryNumber: null };
  if (options.dryRun || !targets.length) return result;

  const { data: keyRow } = await supabase
    .from('project_private_keys')
    .select('encrypted_private_key')
    .eq('project_id', options.projectId)
    .maybeSingle();
  let key: JsonWebKey | null = null;
  try {
    key = keyRow?.encrypted_private_key ? await unwrapPrivateKey(String(keyRow.encrypted_private_key)) : null;
  } catch {
    key = null;
  }
  if (!key || !privateKeyMatchesPublic(key, project.rsa_public_key)) {
    throw new NameReentryKeyError('project key unavailable');
  }

  for (const row of targets.slice(0, BATCH_LIMIT)) {
    result.lastEntryNumber = Number(row.entry_number);
    try {
      // 古い鍵のままの行は、宛先を読めない(メールアドレスを戻していない行)
      if (!row.encrypted_pii || Number(row.pii_key_version ?? 0) < projectVersion) throw new Error('old key');
      const pii = await decryptPii(String(row.encrypted_pii), key);
      const email = String(pii.email || '').normalize('NFKC').trim().toLowerCase();
      if (!email) throw new Error('no email');
      await options.send({
        projectId: options.projectId,
        projectName: String(project.name || options.projectId),
        entryId: String(row.id),
        entryNumber: Number(row.entry_number),
        email,
        deadline: project.waitlist_promotion_period_end ? String(project.waitlist_promotion_period_end) : null,
      });
      result.sent += 1;
    } catch (error) {
      // 宛先は error に入りうるので、種類だけを残す
      console.error(`[name-reentry-mail] failed for entry ${row.id}: ${error instanceof Error ? error.name : 'error'}`);
      result.failed += 1;
    }
  }
  result.remaining = Math.max(0, targets.length - result.sent - result.failed);
  return result;
}

// 期限は「その時刻になったら締め切り」なので、メールには1分前を出す(0:00 なら前の日の 23:59)。日本時間。
export function formatReentryDeadline(deadline: string | null) {
  if (!deadline) return '';
  const time = new Date(deadline).getTime();
  if (Number.isNaN(time)) return '';
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('ja-JP', {
      timeZone: 'Asia/Tokyo',
      year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(time - 60 * 1000)).map((part) => [part.type, part.value]),
  );
  return `${parts.year}年${parts.month}月${parts.day}日 ${parts.hour}:${parts.minute}`;
}
