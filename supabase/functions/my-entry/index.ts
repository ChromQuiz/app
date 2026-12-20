// my-entry — マイエントリー(my.html)のハブAPI
//
// 認証(emailHash+パスワードハッシュ または 短命トークン)に成功すると、
//   - エントリーサマリー(公開プロフィール + 状態)
//   - 当日受付二次元コードの署名付き画像URL(メールと同一データ・同一署名)
//   - スライド延長された新しいセッショントークン
// を返す。パスワードや復号PIIは返さない・保存しない。

import { handleOptions, jsonResponse, serverErrorResponse, withCors } from '../_shared/http.ts';
import { createServiceClient } from '../_shared/supabase.ts';
import {
  PARTICIPANT_CONFIG_ERROR_MESSAGE,
  ParticipantAuthError,
  ParticipantHashConfigError,
  issueParticipantToken,
  resolveParticipantAuth,
} from '../_shared/participant_auth.ts';
import { SigningConfigError } from '../_shared/signing.ts';
import { clientIp } from '../_shared/rate_limit.ts';
import { makeQrSvg } from '../_shared/qr.ts';
import { ensureCheckinCode } from '../_shared/qr_token.ts';
import { isEntryWindowOpen, isWithinPeriod } from '../_shared/entry_window.ts';
import { nameReentryState } from '../_shared/name_reentry.ts';

const ENTRY_COLUMNS = [
  'id',
  'entry_number',
  'status',
  'checked_in',
  'entry_name',
  'affiliation',
  'grade',
  'message',
  'inquiry',
  'is_chubu',
  'created_at',
  'pii_key_version',
  'pii_names_missing',
  'pii_reentered_at',
].join(', ');

Deno.serve(withCors(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  if (req.method !== 'POST') return jsonResponse({ error: 'この方法ではアクセスできません。' }, 405);

  try {
    const body = await req.json();
    const projectId = String(body.projectId || '');
    if (!projectId) return jsonResponse({ error: '大会情報が見つかりません。メール内のリンクから開き直してください。' }, 400);

    const supabase = createServiceClient();
    const { entry, emailHash } = await resolveParticipantAuth(supabase, body, ENTRY_COLUMNS, { ip: clientIp(req) });

    const { data: project, error: projectError } = await supabase
      .from('projects')
      .select('name, entry_open, period_start, period_end, disclosure_enabled, disclosure_period_start, disclosure_period_end, pii_key_version, waitlist_promotion_period_end')
      .eq('id', projectId)
      .single();
    if (projectError || !project) return jsonResponse({ error: '大会が見つかりません。URLを確認してください。' }, 404);

    const entryId = String(entry.id);
    const status = String(entry.status || '');
    const checkedIn = entry.checked_in === true;

    // キャンセル済みでもサマリーは返す(状態を本人が確認できることが目的)。
    // 操作可否はクライアント表示 + 各Edge Functionの再検証で二重に守る。
    // 編集は受付中だけ、遅刻の連絡は受付が終わってから(受付中でないとき)だけ。
    // 受付中は編集、受付が終わったら遅刻の連絡、と切り替わるので、同じ時期に両方が出ることはない。
    const entryWindowOpen = isEntryWindowOpen(project);
    const editable = !checkedIn
      && (status === 'registered' || status === 'waitlist')
      && entryWindowOpen;

    const canMarkLate = !checkedIn && status === 'registered' && !entryWindowOpen;
    const cancellable = !checkedIn && status !== 'canceled';

    // 成績照会の対象は、当日受付を済ませた人だけ(順位も受付済みの人の中で付ける)
    const disclosureOpen = project.disclosure_enabled === true
      && isWithinPeriod(project.disclosure_period_start, project.disclosure_period_end)
      && checkedIn;

    // 当日受付二次元コード — 受付コード(V8)を埋め込む。素の entry UUID は埋め込まない。表示のたびに DB のハッシュも合わせる。
    // メール(send-email/checkin-qr)と同一形式なので受付側でそのまま読める。
    // キャンセル済みの二次元コードは受付で弾かれるため返さない。
    const checkinCode = status === 'canceled' ? null : await ensureCheckinCode(supabase, entryId);
    const qrSvg = checkinCode ? await makeQrSvg(checkinCode) : '';

    // 氏名・カナの入れ直し(大会の鍵を作り直した大会で、古い鍵のまま・氏名が空の人)。受付済みでも入れられる
    const nameReentry = nameReentryState(entry, project);

    const { token, expiresAt } = await issueParticipantToken({ projectId, entryId, emailHash });

    return jsonResponse({
      ok: true,
      token,
      tokenExpiresAt: expiresAt,
      projectName: project.name || projectId,
      qrSvg,
      capabilities: { editable, canMarkLate, cancellable, disclosureOpen, nameReentry },
      entry: {
        id: entryId,
        entryNumber: entry.entry_number,
        status,
        checkedIn,
        entryName: entry.entry_name,
        affiliation: entry.affiliation,
        grade: entry.grade,
        message: entry.message,
        inquiry: entry.inquiry,
        isChubu: entry.is_chubu === true,
      },
    });
  } catch (error) {
    if (error instanceof ParticipantAuthError) {
      return jsonResponse({ error: error.message }, error.status);
    }
    if (error instanceof SigningConfigError) {
      console.error('[my-entry] signing secret is not configured');
      return jsonResponse({ error: '現在この操作を受け付けられません。時間をおいてもう一度お試しください。' }, 503);
    }
    if (error instanceof ParticipantHashConfigError) {
      console.error('[my-entry] participant hash pepper is not configured');
      return jsonResponse({ error: PARTICIPANT_CONFIG_ERROR_MESSAGE }, 503);
    }
    return serverErrorResponse(error, 'my-entry');
  }
}));
