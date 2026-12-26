import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 採点画面の連打: 判定が飛ぶ・未採点のまま完了になる、を防ぐ
const read = path => readFileSync(resolve(import.meta.dirname, '..', path), 'utf8');
const question = read('js/question.js');

function extract(header) {
  const start = question.indexOf(header);
  expect(start, header).toBeGreaterThanOrEqual(0);
  return question.slice(start, question.indexOf('\n}', start) + 2);
}

describe('判定キーの連打', () => {
  const press = ({ ready = true, busy = false, selected = 0 }) => new Function('answerCards', 'selectedIndex', 'scoringReady', 'nextQuestionBusy', 'calls',
    `const mark = (id, r) => calls.push(id + ':' + r); const advanceSelection = () => calls.push('advance');
     ${extract('function markSelected(status)')}; markSelected('correct'); return calls;`)([{ entryId: 'a' }], selected, ready, busy, []);

  it('判定を付けて、次のカードへ移る', () => {
    expect(press({})).toEqual(['a:correct', 'advance']);
  });

  it('カードを並べ終える前・次の問題へ進む途中・答案でないカードでは、判定も移動もしない', () => {
    expect(press({ ready: false })).toEqual([]);
    expect(press({ busy: true })).toEqual([]);
    expect(press({ selected: 1 })).toEqual([]);
  });

  it('M・X・H は、押しっぱなしの繰り返しでは判定を付けない', () => {
    for (const result of ['correct', 'wrong', 'hold']) expect(question).toContain(`if (!e.repeat) markSelected('${result}');`);
  });
});

describe('完了にする前の確認', () => {
  const next = async (scoringReady, myScores) => {
    const calls = [];
    const deps = {
      scoringReady, myScores, inFlightMarks: [], answerCards: [{ entryId: 'a' }, { entryId: 'b' }], isCompleted: false, isBlankMode: false,
      selectCard: i => calls.push(`select ${i}`), CIQSupabaseAPI: { completeQuestionScoring: async () => calls.push('complete') },
      navigateToNextScoringQuestion: async () => calls.push('next'), showToast: () => {}, errorDetail: String, projectId: 'p', slotQuestion: 1,
    };
    await new Function(...Object.keys(deps), `let nextQuestionBusy = false; ${extract('async function goToNextQuestion()')}; return goToNextQuestion();`)(...Object.values(deps));
    return calls;
  };

  it('自分の判定を読み込む前は、完了にしない', async () => {
    expect(await next(false, { a: 'correct', b: 'correct' })).toEqual([]);
  });

  it('判定の入っていない答案(undefined)も、未採点として扱う', async () => {
    expect(await next(true, { a: 'correct' })).toEqual(['select 1']);
  });
});

describe('判定の読み直し', () => {
  it('読み込んでいる間に保存した判定を、未採点に戻さない。失敗した答案は、サーバーの内容にする', async () => {
    let respond;
    const latestMarks = new Map([['a', 1], ['b', 2]]);
    const pendingWrites = { b: 'wrong' };
    const run = new Function('CIQSupabaseAPI', 'latestMarks', 'pendingWrites', `
      let myScores = { a: null, b: 'wrong', c: null, d: null }; let scoringReady = false;
      const answerCards = ['a', 'b', 'c', 'd'].map(entryId => ({ entryId }));
      const projectId = 'p', currentQ = 1, currentMemberId = 'm', renderGrid = () => {}, setInitialSelectionToFirstUnscored = () => {};
      ${extract('async function refreshVotes()')};
      return { refreshVotes, set: (id, r) => { myScores[id] = r; }, get: () => ({ ...myScores }) };`)(
      { listMyQuestionScoreVotes: () => new Promise((r) => { respond = r; }) }, latestMarks, pendingWrites);
    const done = run.refreshVotes();
    delete pendingWrites.b;           // 読み込み前から保存中だった b が、保存できた
    latestMarks.set('c', 3); run.set('c', 'correct'); // 読み込み中に c を判定して、保存できた
    respond([{ entry_id: 'a', result: 'hold' }]);
    await done;
    expect(run.get()).toEqual({ a: 'hold', b: 'wrong', c: 'correct', d: null });
  });
});

describe('サーバーの確認(マイグレーション)', () => {
  const body = (path) => read(path).match(/create or replace function public\.complete_question_scoring\([\s\S]*?\n\$\$;/)[0];
  const now = body('supabase/migrations/202612270001_require_all_votes_to_complete.sql');
  const before = body('supabase/migrations/202612260002_blank_reviews.sql');

  it('完了を記録する前に、自分の未採点を断る。ほかの処理は変えない', () => {
    expect(now.indexOf('まだ採点していない答案があります')).toBeGreaterThan(0);
    expect(now.indexOf('まだ採点していない答案があります')).toBeLessThan(now.indexOf('set completed_at = now()'));
    const added = now.slice(now.indexOf('  -- 通常の問題: 採点画面に出る答案'), now.indexOf('  update public.question_scorers\n'));
    expect(now.replace(added, '')).toBe(before);
    expect(question).toContain("includes('まだ採点していない答案')");
  });
});
