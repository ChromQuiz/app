// restore-entry-emails — 古い鍵(失われた鍵)で暗号化された行に、運営が送信記録から拾ったメールアドレスを戻す。
//
// 呼べるのは、その大会の所有者・管理者だけ。行ごとに、
//   1. メールアドレスが、その行の email_hash_v2(参加者がログインに使う照合用の値)と一致するか
//   2. 行が古い鍵のまま・キャンセル済みでないか(restore_entry_email の中で確かめる)
// を確かめてから、ブラウザが大会の今の公開鍵で暗号化した encrypted_pii を保存する。
// メールアドレスそのものは保存せず、応答にも記録にも出さない(応答は行ごとの結果だけ)。

import { handleOptions, jsonResponse, serverErrorResponse, withCors } from '../_shared/http.ts';
import { createServiceClient } from '../_shared/supabase.ts';
import { getBearerToken, loadProjectPublicKey, requireAdminMember } from '../_shared/project_key.ts';
import { emailHashFromNormalized } from '../_shared/email_verify.ts';
import { isValidEmailAddress } from '../_shared/email_address.ts';
import { pepperHash } from '../_shared/participant_hash.ts';
import { logServiceEvent } from '../_shared/audit.ts';

const MAX_ITEMS = 300;
const MAX_CIPHERTEXT = 20000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

// 画面(normalizeEmailInput + toLowerCase)・send-email と同じ正規化
function normalizeEmail(value: unknown) {
  return String(value ?? '').normalize('NFKC').trim().toLowerCase();
}

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

type Item = { entryId: string; email: string; encryptedPii: string };
type Result = 'restored' | 'mismatch' | 'skipped' | 'invalid';

Deno.serve(withCors(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  if (req.method !== 'POST') return jsonResponse({ error: 'この方法ではアクセスできません。' }, 405);

  try {
    const token = getBearerToken(req);
    const body = await req.json().catch(() => ({}));
    const projectId = String(body.projectId || '');
    if (!projectId) return jsonResponse({ error: '大会の情報が見つかりません。ページを再読み込みして、もう一度お試しください。' }, 400);
    const items: Item[] = Array.isArray(body.items) ? body.items : [];
    if (!items.length) return jsonResponse({ error: '戻すメールアドレスがありません。' }, 400);
    if (items.length > MAX_ITEMS) return jsonResponse({ error: `一度に戻せるのは ${MAX_ITEMS} 件までです。` }, 400);

    const supabase = createServiceClient();
    const member = await requireAdminMember(supabase, projectId, token);

    // ブラウザが、大会の今の公開鍵で暗号化したか(作り直しの前に開いた画面で暗号化していないか)
    const publicKey = await loadProjectPublicKey(supabase, projectId);
    if (!publicKey?.n || String(body.publicKeyN || '') !== String(publicKey.n)) {
      return jsonResponse({ error: '大会の鍵が新しくなっています。ページを再読み込みして、もう一度お試しください。', code: 'STALE_PUBLIC_KEY' }, 409);
    }

    const ids = [...new Set(items.map((item) => String(item?.entryId || '')).filter((id) => UUID.test(id)))];
    const { data: rows, error } = await supabase
      .from('entries')
      .select('id, email_hash_v2')
      .eq('project_id', projectId)
      .in('id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000']);
    if (error) throw error;
    const hashById = new Map((rows || []).map((row: { id: string; email_hash_v2: string | null }) => [row.id, String(row.email_hash_v2 || '')]));

    const results: { entryId: string; result: Result }[] = [];
    const counts: Record<Result, number> = { restored: 0, mismatch: 0, skipped: 0, invalid: 0 };
    for (const item of items) {
      const entryId = String(item?.entryId || '');
      const email = normalizeEmail(item?.email);
      const encryptedPii = String(item?.encryptedPii || '');
      let result: Result;
      if (!UUID.test(entryId) || !isValidEmailAddress(email)
        || !encryptedPii || encryptedPii.length > MAX_CIPHERTEXT || !BASE64.test(encryptedPii)) {
        result = 'invalid';
      } else if (!hashById.has(entryId)) {
        result = 'skipped';
      } else {
        const expected = hashById.get(entryId) || '';
        const actual = await pepperHash(await emailHashFromNormalized(email));
        if (!expected || !safeEqual(expected, actual)) {
          result = 'mismatch';
        } else {
          const { data: restored, error: restoreError } = await supabase.rpc('restore_entry_email', {
            p_project_id: projectId,
            p_entry_id: entryId,
            p_encrypted_pii: encryptedPii,
          });
          if (restoreError) throw restoreError;
          result = restored === true ? 'restored' : 'skipped';
        }
      }
      counts[result] += 1;
      results.push({ entryId, result });
    }

    await logServiceEvent(supabase, {
      projectId,
      action: 'entry_emails_restored',
      actorKind: 'staff',
      actorUserId: member.user_id,
      actorMemberId: member.id,
      afterData: counts,
    });

    return jsonResponse({ ok: true, counts, results });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === 'Forbidden') return jsonResponse({ error: 'この大会のメールアドレスを戻す権限がありません。' }, 403);
    if (message.includes('Authentication')) return jsonResponse({ error: 'Googleログインが必要です。' }, 401);
    return serverErrorResponse(error, 'restore-entry-emails');
  }
}));
