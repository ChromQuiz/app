// reenter-entry-names — 参加者が、マイエントリーで氏名・カナを入れ直す(大会の鍵を作り直した大会)。
//
// 本人のログイン(マイエントリーのトークン)を確かめ、
//   1. ブラウザが大会の今の公開鍵で暗号化したか(作り直しの前に開いた画面で暗号化していないか)
//   2. 暗号の中のメールアドレスが、ログインに使うメールアドレスと同じか(ブラウザが平文でも送り、照合用の値と比べる)
// を確かめてから、reenter_entry_names で保存する。キャンセル済み・入れ直しの要らない行・書き直せる期限を
// 過ぎた行には書かない。メールアドレス・氏名は保存せず、応答にも記録にも出さない。

import { handleOptions, jsonResponse, serverErrorResponse, withCors } from '../_shared/http.ts';
import { createServiceClient } from '../_shared/supabase.ts';
import {
  PARTICIPANT_CONFIG_ERROR_MESSAGE,
  ParticipantAuthError,
  ParticipantHashConfigError,
  resolveParticipantAuth,
} from '../_shared/participant_auth.ts';
import { SigningConfigError } from '../_shared/signing.ts';
import { clientIp, clientIpHash } from '../_shared/rate_limit.ts';
import { loadProjectPublicKey } from '../_shared/project_key.ts';
import { emailHashFromNormalized } from '../_shared/email_verify.ts';
import { isValidEmailAddress } from '../_shared/email_address.ts';
import { pepperHash } from '../_shared/participant_hash.ts';
import { logServiceEvent } from '../_shared/audit.ts';
import { nameReentryState } from '../_shared/name_reentry.ts';

const MAX_CIPHERTEXT = 20000;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const STALE_KEY_ERROR = '大会の情報が新しくなっています。ページを再読み込みして、もう一度入力してください。';

function normalizeEmail(value: unknown) {
  return String(value ?? '').normalize('NFKC').trim().toLowerCase();
}

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const RESULT_ERRORS: Record<string, { status: number; error: string }> = {
  not_found: { status: 404, error: 'エントリーが見つかりません。もう一度ログインしてください。' },
  canceled: { status: 409, error: 'このエントリーはキャンセルされています。' },
  not_needed: { status: 409, error: '氏名の入力は済んでいます。' },
  closed: { status: 409, error: '氏名の入力は済んでいます。期限を過ぎたため、書き直しはできません。変更が必要な場合は運営へ連絡してください。' },
};

Deno.serve(withCors(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  if (req.method !== 'POST') return jsonResponse({ error: 'この方法ではアクセスできません。' }, 405);

  try {
    const body = await req.json().catch(() => ({}));
    const projectId = String(body.projectId || '');
    if (!projectId) return jsonResponse({ error: '大会情報が見つかりません。メール内のリンクから開き直してください。' }, 400);
    if (!body.token) return jsonResponse({ error: 'セッションの有効期限が切れました。もう一度ログインしてください。' }, 401);

    const encryptedPii = String(body.encryptedPii || '');
    const email = normalizeEmail(body.email);
    if (!encryptedPii || encryptedPii.length > MAX_CIPHERTEXT || !BASE64.test(encryptedPii) || !isValidEmailAddress(email)) {
      return jsonResponse({ error: '入力内容を確認できませんでした。ページを再読み込みして、もう一度入力してください。' }, 400);
    }

    const supabase = createServiceClient();
    const { entry } = await resolveParticipantAuth(
      supabase,
      { projectId, token: String(body.token) },
      'id, status, email_hash_v2, pii_key_version, pii_names_missing, pii_reentered_at',
      { ip: clientIp(req) },
    );

    const publicKey = await loadProjectPublicKey(supabase, projectId);
    if (!publicKey?.n || String(body.publicKeyN || '') !== String(publicKey.n)) {
      return jsonResponse({ error: STALE_KEY_ERROR, code: 'STALE_PUBLIC_KEY' }, 409);
    }

    const expected = String(entry.email_hash_v2 || '');
    const actual = await pepperHash(await emailHashFromNormalized(email));
    if (!expected || !safeEqual(expected, actual)) {
      return jsonResponse({ error: 'ログインに使ったメールアドレスと一致しません。ログアウトして、もう一度ログインしてください。' }, 409);
    }

    const { data: result, error: rpcError } = await supabase.rpc('reenter_entry_names', {
      p_project_id: projectId,
      p_entry_id: String(entry.id),
      p_encrypted_pii: encryptedPii,
    });
    if (rpcError) throw rpcError;
    if (result !== 'ok') {
      const failure = RESULT_ERRORS[String(result)] || { status: 409, error: '氏名を保存できませんでした。' };
      return jsonResponse({ error: failure.error, code: String(result) }, failure.status);
    }

    const { data: refreshed, error: refreshedError } = await supabase
      .from('entries')
      .select('status, pii_key_version, pii_names_missing, pii_reentered_at')
      .eq('id', entry.id)
      .single();
    if (refreshedError || !refreshed) throw refreshedError || new Error('reentry result missing');
    const { data: project, error: projectError } = await supabase
      .from('projects')
      .select('pii_key_version, waitlist_promotion_period_end')
      .eq('id', projectId)
      .single();
    if (projectError || !project) throw projectError || new Error('project missing');

    await logServiceEvent(supabase, {
      projectId,
      action: 'entry.names_reentered',
      targetId: String(entry.id),
      actorKind: 'participant',
      actorIpHash: await clientIpHash(req),
    });

    return jsonResponse({ ok: true, nameReentry: nameReentryState(refreshed, project) });
  } catch (error) {
    if (error instanceof ParticipantAuthError) {
      return jsonResponse({ error: error.message }, error.status);
    }
    if (error instanceof SigningConfigError) {
      console.error('[reenter-entry-names] signing secret is not configured');
      return jsonResponse({ error: '現在この操作を受け付けられません。時間をおいてもう一度お試しください。' }, 503);
    }
    if (error instanceof ParticipantHashConfigError) {
      console.error('[reenter-entry-names] participant hash pepper is not configured');
      return jsonResponse({ error: PARTICIPANT_CONFIG_ERROR_MESSAGE }, 503);
    }
    return serverErrorResponse(error, 'reenter-entry-names');
  }
}));
