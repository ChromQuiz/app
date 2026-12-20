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
import { logServiceEvent } from '../_shared/audit.ts';
import { isEntryWindowOpen } from '../_shared/entry_window.ts';
import { mergeParticipantProfile, validateEntryInput } from '../_shared/entry_profile.ts';
import { triggerPromotionNotices } from '../_shared/promotion_notice.ts';
import { loadProjectPublicKey } from '../_shared/project_key.ts';

type PublicProfile = {
  entryName?: string;
  affiliation?: string;
  grade?: string;
  message?: string;
  inquiry?: string;
  isChubu?: boolean;
};

Deno.serve(withCors(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  if (req.method !== 'POST') return jsonResponse({ error: 'この方法ではアクセスできません。' }, 405);

  try {
    const body = await req.json();
    const {
      projectId,
      encryptedPii,
      publicProfile,
      baseProfile,
    }: {
      projectId?: string;
      encryptedPii?: string;
      publicProfile?: PublicProfile;
      // フォームを開いたときの値。これと同じ欄は「触っていない」ので、運営が直した今の値を残す
      baseProfile?: PublicProfile;
    } = body;

    if (!projectId) {
      return jsonResponse({ error: '大会情報が見つかりません。メール内のリンクから開き直してください。' }, 400);
    }

    const supabase = createServiceClient();
    const { data: project, error: projectError } = await supabase
      .from('projects')
      .select('entry_open, period_start, period_end')
      .eq('id', projectId)
      .single();
    if (projectError || !project) return jsonResponse({ error: '大会が見つかりません。URLを確認してください。' }, 404);
    if (!isEntryWindowOpen(project)) {
      return jsonResponse({ error: '現在エントリー内容の編集はできません。' }, 403);
    }

    const { entry } = await resolveParticipantAuth(
      supabase,
      body,
      'id, entry_number, entry_name, affiliation, grade, message, inquiry, is_chubu, status, checked_in',
      { ip: clientIp(req) },
    );

    if (entry.status === 'canceled') {
      return jsonResponse({ error: 'このエントリーはキャンセルされています。' }, 409);
    }
    if (entry.checked_in) {
      return jsonResponse({ error: '受付済みのため、エントリー内容は編集できません。変更が必要な場合は運営へ連絡してください。' }, 409);
    }

    if (!encryptedPii) {
      return jsonResponse({
        ok: true,
        entry: {
          id: entry.id,
          entryNumber: entry.entry_number,
          entryName: entry.entry_name,
          affiliation: entry.affiliation,
          grade: entry.grade,
          message: entry.message,
          inquiry: entry.inquiry,
          isChubu: entry.is_chubu,
          status: entry.status,
        },
      });
    }

    const inputError = validateEntryInput(publicProfile, encryptedPii);
    if (inputError) return jsonResponse({ error: inputError }, 400);

    // 大会の今の公開鍵で暗号化したか(鍵を作り直す前に開いた画面で暗号化していないか)
    const publicKey = await loadProjectPublicKey(supabase, projectId);
    if (!publicKey?.n || String(body.publicKeyN || '') !== String(publicKey.n)) {
      return jsonResponse({ error: '大会の情報が新しくなっています。ページを再読み込みして、もう一度入力してください。', code: 'STALE_PUBLIC_KEY' }, 409);
    }

    const profile = publicProfile || {};
    const merged = mergeParticipantProfile(
      {
        entryName: entry.entry_name,
        affiliation: entry.affiliation,
        grade: entry.grade,
        message: entry.message,
      },
      profile,
      baseProfile && typeof baseProfile === 'object' ? baseProfile : null,
    );
    const { data: updated, error: updateError } = await supabase
      .from('entries')
      .update({
        encrypted_pii: encryptedPii,
        entry_name: merged.entryName,
        affiliation: merged.affiliation,
        grade: merged.grade,
        message: merged.message,
        inquiry: profile.inquiry || null,
        is_chubu: Boolean(profile.isChubu),
      })
      .eq('id', entry.id)
      .neq('status', 'canceled')
      .eq('checked_in', false)
      .select('id, entry_number, status')
      .single();

    if (updateError || !updated) {
      return jsonResponse({ error: 'エントリーを更新できませんでした。' }, 500);
    }

    const { error: recomputeError } = await supabase
      .rpc('recompute_entry_statuses', {
        p_project_id: projectId,
        p_allow_waitlist_promotion: true,
      });
    if (recomputeError) throw recomputeError;
    triggerPromotionNotices(projectId);

    const { data: refreshed, error: refreshedError } = await supabase
      .from('entries')
      .select('id, entry_number, status')
      .eq('id', entry.id)
      .single();
    if (refreshedError || !refreshed) {
      return jsonResponse({ error: 'エントリーの更新結果を確認できませんでした。' }, 500);
    }

    await logServiceEvent(supabase, {
      projectId,
      action: 'entry.edit',
      targetId: String(refreshed.id),
      actorKind: 'participant',
      actorIpHash: await clientIpHash(req),
      afterData: { status: refreshed.status },
    });

    return jsonResponse({
      ok: true,
      entry: {
        id: refreshed.id,
        entryNumber: refreshed.entry_number,
        status: refreshed.status,
      },
    });
  } catch (error) {
    if (error instanceof ParticipantAuthError) {
      return jsonResponse({ error: error.message }, error.status);
    }
    if (error instanceof SigningConfigError) {
      console.error('[edit-entry] signing secret is not configured');
      return jsonResponse({ error: '現在この操作を受け付けられません。時間をおいてもう一度お試しください。' }, 503);
    }
    if (error instanceof ParticipantHashConfigError) {
      console.error('[edit-entry] participant hash pepper is not configured');
      return jsonResponse({ error: PARTICIPANT_CONFIG_ERROR_MESSAGE }, 503);
    }
    return serverErrorResponse(error, 'edit-entry');
  }
}));
