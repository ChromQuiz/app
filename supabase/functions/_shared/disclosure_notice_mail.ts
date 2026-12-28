// disclosure_notice_mail.ts — 成績照会のお知らせのメールを、受付済みの人に送る。
//
// 運営(所有者・管理者)が結果タブのボタンから頼む。自動では送らない。
// 送れるのは、参加者が実際に成績を見られるとき(成績照会が照会中で、全問が完了)だけ。disclose-result と同じ条件。
// 宛先はサーバーが大会の秘密鍵で復号し、メモリにだけ置く(ログに出さない・保存しない)。
// 同じ人に二度送らないよう、email_events に「送信待ち・送信済み」のこのメールがある人は飛ばす(送れなかった人には、もう一度送れる)。
// 1回の呼び出しで送るのは BATCH_LIMIT 件まで。残りは、画面が続けて呼ぶ。

import { createServiceClient } from './supabase.ts';
import { privateKeyMatchesPublic, unwrapPrivateKey } from './project_key.ts';
import { decryptPii } from './pii_decrypt.ts';
import { selectAllRows } from './select_all.ts';

type Supabase = ReturnType<typeof createServiceClient>;

export const DISCLOSURE_NOTICE_TEMPLATE = 'disclosure_notice';
const BATCH_LIMIT = 30;

export type DisclosureNoticeSend = (args: {
  projectId: string;
  projectName: string;
  entryId: string;
  entryNumber: number;
  email: string;
  deadline: string | null;
}) => Promise<void>;

// ready: いま送れるか。lastEntryNumber: この回で最後に扱った受付番号(画面は、次の回でそれより後ろだけを頼む)
export type DisclosureNoticeResult = {
  ready: boolean;
  pending: number;
  sent: number;
  failed: number;
  remaining: number;
  lastEntryNumber: number | null;
};

export class DisclosureNoticeKeyError extends Error {}
export class DisclosureNoticeNotReadyError extends Error {}

type EntryRow = { id: string; entry_number: number; encrypted_pii: string | null; pii_key_version: number | null };

async function alreadyNotified(supabase: Supabase, projectId: string, entryId: string) {
  const { data, error } = await supabase
    .from('email_events')
    .select('id')
    .eq('project_id', projectId)
    .eq('entry_id', entryId)
    .eq('template', DISCLOSURE_NOTICE_TEMPLATE)
    .in('status', ['queued', 'sent'])
    .limit(1);
  if (error) throw error;
  return Boolean(data?.length);
}

async function listTargets(supabase: Supabase, projectId: string) {
  const entries = await selectAllRows<EntryRow>((from, to) => supabase
    .from('entries')
    .select('id, entry_number, encrypted_pii, pii_key_version')
    .eq('project_id', projectId)
    .eq('checked_in', true)
    .neq('status', 'canceled')
    .order('entry_number', { ascending: true })
    .range(from, to));
  const events = await selectAllRows<{ entry_id: string | null }>((from, to) => supabase
    .from('email_events')
    .select('entry_id')
    .eq('project_id', projectId)
    .eq('template', DISCLOSURE_NOTICE_TEMPLATE)
    .in('status', ['queued', 'sent'])
    .order('id', { ascending: true })
    .range(from, to));
  const done = new Set(events.map((event) => String(event.entry_id || '')));
  return entries.filter((row) => !done.has(String(row.id)));
}

export async function processDisclosureNotices(
  supabase: Supabase,
  options: { projectId: string; dryRun?: boolean; afterEntryNumber?: number; send: DisclosureNoticeSend },
): Promise<DisclosureNoticeResult> {
  const { data: project, error: projectError } = await supabase
    .from('projects')
    .select('id, name, rsa_public_key, pii_key_version, disclosure_enabled, disclosure_period_start, disclosure_period_end')
    .eq('id', options.projectId)
    .single();
  if (projectError || !project) throw new Error('Project not found');
  const projectVersion = Number(project.pii_key_version ?? 1);

  const now = Date.now();
  const isOpen = project.disclosure_enabled === true
    && !(project.disclosure_period_start && new Date(project.disclosure_period_start).getTime() > now)
    && !(project.disclosure_period_end && new Date(project.disclosure_period_end).getTime() < now);
  let ready = false;
  if (isOpen) {
    const { data: confirmation, error } = await supabase
      .rpc('scoring_confirmation', { p_project_id: options.projectId })
      .single();
    if (error) throw error;
    ready = (confirmation as { confirmed?: boolean } | null)?.confirmed === true;
  }
  if (!ready && !options.dryRun) throw new DisclosureNoticeNotReadyError('disclosure is not available');

  const after = Number.isFinite(options.afterEntryNumber) ? Number(options.afterEntryNumber) : -Infinity;
  const targets = (await listTargets(supabase, options.projectId))
    .filter((row) => Number(row.entry_number) > after);
  const result: DisclosureNoticeResult = {
    ready, pending: targets.length, sent: 0, failed: 0, remaining: targets.length, lastEntryNumber: null,
  };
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
    throw new DisclosureNoticeKeyError('project key unavailable');
  }

  const batch = targets.slice(0, BATCH_LIMIT);
  for (const row of batch) {
    result.lastEntryNumber = Number(row.entry_number);
    try {
      // 一覧を作ったあとに、別の管理者が同じボタンで送ったかもしれないので、送る直前にも確かめる
      if (await alreadyNotified(supabase, options.projectId, String(row.id))) continue;
      // 古い鍵のままの行は、宛先を読めない
      if (!row.encrypted_pii || Number(row.pii_key_version ?? 1) < projectVersion) throw new Error('old key');
      const pii = await decryptPii(String(row.encrypted_pii), key);
      const email = String(pii.email || '').normalize('NFKC').trim().toLowerCase();
      if (!email) throw new Error('no email');
      await options.send({
        projectId: options.projectId,
        projectName: String(project.name || options.projectId),
        entryId: String(row.id),
        entryNumber: Number(row.entry_number),
        email,
        deadline: project.disclosure_period_end ? String(project.disclosure_period_end) : null,
      });
      result.sent += 1;
    } catch (error) {
      // 宛先は error に入りうるので、種類だけを残す
      console.error(`[disclosure-notice] failed for entry ${row.id}: ${error instanceof Error ? error.name : 'error'}`);
      result.failed += 1;
    }
  }
  result.remaining = targets.length - batch.length;
  return result;
}
