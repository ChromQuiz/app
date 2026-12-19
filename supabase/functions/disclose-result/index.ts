import { handleOptions, jsonResponse, serverErrorResponse, withCors } from '../_shared/http.ts';
import { createServiceClient } from '../_shared/supabase.ts';
import { selectAllRows } from '../_shared/select_all.ts';
import {
  PARTICIPANT_CONFIG_ERROR_MESSAGE,
  ParticipantAuthError,
  ParticipantHashConfigError,
  resolveParticipantAuth,
} from '../_shared/participant_auth.ts';
import { SigningConfigError } from '../_shared/signing.ts';
import { clientIp } from '../_shared/rate_limit.ts';
import { assignRanks, compareRank, firstHalfScoreFromAnswers, ordinal, streaksFromAnswers } from '../_shared/ranking.ts';

type EntryRow = {
  id: string;
  entry_number: number;
  affiliation: string | null;
  grade: string | null;
};

type AuthEntryRow = EntryRow & {
  status: string;
  checked_in: boolean;
};

type FinalResultRow = {
  entry_id: string;
  question_number: number;
  result: string;
};

Deno.serve(withCors(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  if (req.method !== 'POST') return jsonResponse({ error: 'この方法ではアクセスできません。' }, 405);

  try {
    const body = await req.json();
    const { projectId } = body;
    if (!projectId) {
      return jsonResponse({ error: '大会情報が見つかりません。URLを確認してください。' }, 400);
    }

    const supabase = createServiceClient();

    const { data: project, error: projectError } = await supabase
      .from('projects')
      .select('id, disclosure_enabled, disclosure_period_start, disclosure_period_end, question_count')
      .eq('id', projectId)
      .single();
    if (projectError || !project) return jsonResponse({ error: '大会が見つかりません。URLを確認してください。' }, 404);
    if (!project.disclosure_enabled) return jsonResponse({ error: '成績照会は現在利用できません。' }, 403);
    const now = Date.now();
    if (project.disclosure_period_start && new Date(project.disclosure_period_start).getTime() > now) {
      return jsonResponse({ error: '成績照会はまだ始まっていません。' }, 403);
    }
    if (project.disclosure_period_end && new Date(project.disclosure_period_end).getTime() < now) {
      return jsonResponse({ error: '成績照会は終了しました。' }, 403);
    }

    const { entry } = await resolveParticipantAuth(
      supabase,
      body,
      'id, entry_number, affiliation, grade, status, checked_in',
      { ip: clientIp(req) },
    );
    const authEntry = entry as unknown as AuthEntryRow;
    // 成績照会の対象は、当日受付を済ませた人だけ(順位もその人たちの中で付ける)
    if (authEntry.checked_in !== true) {
      return jsonResponse({ error: 'このエントリーは成績照会の対象外です。受付を済ませた方が対象です。' }, 409);
    }

    // 全問の採点が完了し、要確認が1件も残っていないときだけ、点数と順位を返す。
    // 確定前に返すと、確定結果のない答案が 0 点として数えられ、誤った順位が参加者に出てしまう。
    const { data: confirmation, error: confirmationError } = await supabase
      .rpc('scoring_confirmation', { p_project_id: projectId })
      .single();
    if (confirmationError) throw confirmationError;
    if (!(confirmation as { confirmed?: boolean } | null)?.confirmed) {
      return jsonResponse({ error: '成績はまだ出ていません。全問の採点が終わってから、もう一度お試しください。' }, 409);
    }

    const { data: entries, error: entriesError } = await supabase
      .from('entries')
      .select('id, entry_number, affiliation, grade')
      .eq('project_id', projectId)
      .eq('checked_in', true)
      .order('entry_number', { ascending: true });
    if (entriesError) throw entriesError;

    // 確定結果は、大会全体で1万件を超える。1回で取ると、サーバーの上限(1000件)で後ろの問題が黙って欠け、
    // 点数と順位が誤って返る。1000件ずつ、全部そろえる。
    const allResults = await selectAllRows<FinalResultRow>((from, to) => supabase
      .from('final_results')
      .select('entry_id, question_number, result')
      .eq('project_id', projectId)
      .order('question_number', { ascending: true })
      .order('entry_id', { ascending: true })
      .range(from, to));

    const resultsByEntry = new Map<string, Map<number, string>>();
    for (const result of (allResults || []) as FinalResultRow[]) {
      if (!resultsByEntry.has(result.entry_id)) {
        resultsByEntry.set(result.entry_id, new Map());
      }
      resultsByEntry.get(result.entry_id)?.set(result.question_number, result.result);
    }

    const ranked = ((entries || []) as EntryRow[]).map((entryRow) => {
      const entryResults = resultsByEntry.get(entryRow.id) || new Map<number, string>();
      const answers: number[] = [];
      for (let q = 1; q <= project.question_count; q += 1) {
        answers.push(entryResults.get(q) === 'correct' ? 1 : 0);
      }
      const score = answers.reduce((sum, answer) => sum + answer, 0);
      const firstHalfScore = firstHalfScoreFromAnswers(answers);
      const streaks = streaksFromAnswers(answers);
      return { entry: entryRow, score, firstHalfScore, streaks, answers, rank: 0 };
    }).sort(compareRank);

    const rankedWithRank = assignRanks(ranked);

    const own = rankedWithRank.find((row) => row.entry.id === authEntry.id);
    if (!own) return jsonResponse({ error: 'このエントリーは成績照会の対象外です。' }, 404);

    return jsonResponse({
      ok: true,
      entryNumber: authEntry.entry_number,
      affiliation: authEntry.affiliation || '',
      grade: authEntry.grade || '',
      rank: ordinal(own.rank),
      rankNumber: own.rank,
      score: own.score,
      firstHalfScore: own.firstHalfScore,
      streaks: own.streaks,
      totalQuestions: project.question_count,
    });
  } catch (error) {
    if (error instanceof ParticipantAuthError) {
      // 認証の失敗は、参加者向けの日本語の文言をそのまま返す（メールとパスワードの不一致は、存在の有無を区別しない同じ文言）
      return jsonResponse({ error: error.message }, error.status);
    }
    if (error instanceof ParticipantHashConfigError) {
      console.error('[disclose-result] participant hash pepper is not configured');
      return jsonResponse({ error: PARTICIPANT_CONFIG_ERROR_MESSAGE }, 503);
    }
    if (error instanceof SigningConfigError) {
      console.error('[disclose-result] signing secret is not configured');
      return jsonResponse({ error: '現在この操作を受け付けられません。時間をおいてもう一度お試しください。' }, 503);
    }
    return serverErrorResponse(error, 'disclose-result');
  }
}));
