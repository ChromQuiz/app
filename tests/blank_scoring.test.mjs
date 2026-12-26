import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = path => readFileSync(resolve(import.meta.dirname, '..', path), 'utf8');
const question = read('js/question.js');
const api = read('js/supabase_api.js');
const judge = read('js/judge.js');
const blank = read('js/blank.js');
const sql = read('supabase/migrations/202612260002_blank_reviews.sql');

// ブラウザのファイルから関数を1つ取り出して、そのまま動かす
function extract(source, header) {
  const start = source.indexOf(header);
  expect(start, header).toBeGreaterThanOrEqual(0);
  return source.slice(start, source.indexOf('\n}', start) + 2);
}

describe('「空欄」で次に開く問題', () => {
  const next = (currentQ, isCompleted, summary) => new Function('currentQ', 'isCompleted', 'summary',
    `${extract(question, 'function getNextBlankQuestion(summary)')}; return getNextBlankQuestion(summary);`)(currentQ, isCompleted, summary);
  const row = (questionNumber, blankCount, myVoted) => ({ questionNumber, blankCount, myVoted });

  it('後ろの未完了の問題へ進み、終えた問題は飛ばす', () => {
    expect(next(3, false, [row(3, 2, 2), row(5, 1, 1), row(9, 4, 1)])).toBe(9);
  });

  it('後ろに無ければ、前に残した未完了の問題へ戻る', () => {
    expect(next(9, false, [row(3, 2, 0), row(9, 4, 4)])).toBe(3);
  });

  it('すべて終えていれば 0(完了にする)', () => {
    expect(next(9, false, [row(3, 2, 2), row(9, 4, 4)])).toBe(0);
  });

  it('完了したあとは、見直しのために番号順に進む', () => {
    expect(next(3, true, [row(3, 2, 2), row(5, 1, 1)])).toBe(5);
    expect(next(5, true, [row(3, 2, 2), row(5, 1, 1)])).toBe(0);
  });
});

describe('採点ボードの「空欄」', () => {
  const slots = (totalQuestions, hasBlankSlot) => new Function('totalQuestions', 'hasBlankSlot',
    ['function lastSlotNumber()', 'function isBlankSlotNumber(q)', 'function slotTitle(q)'].map(h => extract(judge, h)).join('\n')
    + '; return { last: lastSlotNumber(), title: slotTitle(lastSlotNumber()) };')(totalQuestions, hasBlankSlot);

  it('空欄があるときだけ、最後の問題の後に1つ足す', () => {
    expect(slots(100, true)).toEqual({ last: 101, title: '空欄' });
    expect(slots(100, false)).toEqual({ last: 100, title: '第100問' });
  });
});

describe('メニューの「空欄」', () => {
  it('「空欄」のページを開く。採点ボードでは、管理者にだけ出す', () => {
    expect(read('admin.html')).toMatch(/<button class="menu-item" data-nav-target="blank\.html">[\s\S]{0,90}空欄/);
    expect(read('judge.html')).toMatch(/<button class="u-hidden menu-item" id="admin-menu-blank" data-nav-target="blank\.html">[\s\S]{0,90}空欄/);
    expect(judge).toMatch(/getElementById\('admin-menu-blank'\)\?\.classList\.remove\('u-hidden'\)/);
  });

  it('必要人数がそろっているときは、別の問題へ移らずに知らせる', () => {
    const full = question.slice(question.indexOf('if (isQuestionFullError(e) && isBlankMode)'));
    expect(full.slice(0, full.indexOf('return;'))).not.toContain('navigateToNextScoringQuestion');
  });
});

describe('採点画面', () => {
  it('通常の採点では空欄を除き、「空欄」のカードでは送られた答案だけを出す', () => {
    expect(question).toContain('(isBlankMode ? card.isBlank && card.blankSent : !card.isBlank)');
  });

  it('全員が空欄の問題は、完了にして次へ進む', () => {
    expect(question).toMatch(/if \(hasOnlyBlanks\) \{[\s\S]*?completeQuestionScoring\(projectId, slotQuestion\);\s*await navigateToNextScoringQuestion/);
  });

  it('空欄の印を、答案と一緒に保存する', () => {
    expect(api).toMatch(/blankCells: blankCells \|\| null/);
  });
});

describe('データベースの権限', () => {
  it('新しい関数は、匿名では呼べない', () => {
    for (const name of ['sent_blank_rows', 'scoring_slot', 'list_blank_reviews', 'review_blanks', 'list_question_answer_cards']) {
      expect(sql, name).toMatch(new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public, anon`));
      expect(sql, name).not.toMatch(new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to [^;]*anon`));
    }
  });
});

describe('次の問題へ進むカード', () => {
  // question.js から goToNextQuestion を取り出し、保存中の判定・未採点・完了の順序を確かめる
  const run = async ({ scores, inFlight = [], completed = false, ready = true }) => {
    const calls = [];
    const body = extract(question, 'async function goToNextQuestion()');
    const deps = {
      inFlightMarks: inFlight,
      answerCards: Object.keys(scores).map(entryId => ({ entryId })),
      myScores: scores,
      selectCard: index => calls.push(`select ${index}`),
      CIQSupabaseAPI: { completeQuestionScoring: async () => { calls.push('complete'); } },
      navigateToNextScoringQuestion: async () => { calls.push('next'); },
      showToast: () => calls.push('toast'), errorDetail: String, projectId: 'p', slotQuestion: 1, isBlankMode: false, scoringReady: ready,
    };
    await new Function(...Object.keys(deps), 'isCompleted', `let nextQuestionBusy = false; ${body}; return goToNextQuestion();`)(...Object.values(deps), completed);
    return calls;
  };

  it('全部判定してあれば、完了にしてから次へ進む', async () => {
    expect(await run({ scores: { a: 'correct', b: 'hold' } })).toEqual(['complete', 'next']);
  });

  it('未採点があれば、完了にせず、最初の未採点の答案へ移る', async () => {
    expect(await run({ scores: { a: 'correct', b: null, c: null } })).toEqual(['select 1']);
  });

  it('保存中の判定が失敗して未採点に戻ったら、完了にしない', async () => {
    const scores = { a: 'correct', b: 'wrong' };
    const failing = Promise.resolve().then(() => { scores.b = null; });
    expect(await run({ scores, inFlight: [failing] })).toEqual(['select 1']);
  });

  it('完了済みの問題では、もう一度完了にせず、次へ進む', async () => {
    expect(await run({ scores: { a: 'correct' }, completed: true })).toEqual(['next']);
  });

  it('判定を付けただけでは、完了にならない', () => {
    expect(extract(question, 'async function saveMark(entryId, result)')).not.toMatch(/completeQuestionScoring|goToNextQuestion/);
  });
});

// question.js の保存まわりを取り出し、通信の遅れと失敗を再現する
function savingHarness({ setScoreVote, refreshVotes = async () => {} }) {
  const from = question.indexOf('function mark(entryId, result)');
  const to = question.indexOf('function selectCard(', from);
  const state = { myScores: { a: null, b: null }, toasts: [], inFlightMarks: new Set() };
  const deps = {
    CIQSupabaseAPI: { setScoreVote }, refreshVotes, myScores: state.myScores, inFlightMarks: state.inFlightMarks,
    showToast: message => state.toasts.push(message), errorDetail: String, renderGrid: () => {},
    pendingWrites: {}, latestMarks: new Map(), voteWrites: new Map(), COMPLETED_NOTICE: '', projectId: 'p', currentQ: 1,
    isCompleted: false, nextQuestionBusy: false,
  };
  state.mark = new Function(...Object.keys(deps), `${question.slice(from, to)}; return mark;`)(...Object.values(deps));
  return state;
}

describe('判定の保存', () => {
  it('すぐに直した判定は、押した順に保存され、最後に押したものが残る', async () => {
    const saved = [];
    const delays = { correct: 20, wrong: 1 };
    const state = savingHarness({
      setScoreVote: async (_p, _q, _e, result) => { await new Promise(r => setTimeout(r, delays[result])); saved.push(result); },
    });
    await Promise.all([state.mark('a', 'correct'), state.mark('a', 'wrong')]);
    expect(saved).toEqual(['correct', 'wrong']);
    expect(state.myScores.a).toBe('wrong');
  });

  it('保存にも読み直しにも失敗したら、未採点に戻す(判定済みのまま完了させない)', async () => {
    const state = savingHarness({
      setScoreVote: async () => { throw new Error('offline'); },
      refreshVotes: async () => { throw new Error('offline'); },
    });
    await state.mark('a', 'correct');
    expect(state.myScores.a).toBeNull();
    expect(state.toasts).toHaveLength(1);
  });
});

describe('「空欄」のカードで、次の問題へ進む', () => {
  const run = async (summary, completed = false) => {
    const calls = [];
    const deps = {
      CIQSupabaseAPI: { listBlankSummary: async () => summary, completeQuestionScoring: async (_p, slot) => { calls.push(`complete ${slot}`); } },
      openBlankQuestion: q => calls.push(`open ${q}`), navigateToNextScoringQuestion: async () => { calls.push('next'); },
      showToast: () => calls.push('toast'), setTimeout: () => {}, location: {}, projectId: 'p', currentQ: 3, slotQuestion: 101,
    };
    const body = extract(question, 'function getNextBlankQuestion(summary)') + extract(question, 'async function goToNextBlankQuestion()');
    await new Function(...Object.keys(deps), 'isCompleted', `${body}; return goToNextBlankQuestion();`)(...Object.values(deps), completed);
    return calls;
  };
  const row = (questionNumber, blankCount, myVoted) => ({ questionNumber, blankCount, myVoted });

  it('残りの問題があれば開き、すべて終えたら完了にする', async () => {
    expect(await run([row(3, 1, 1), row(5, 2, 0)])).toEqual(['open 5']);
    expect(await run([row(3, 1, 1), row(5, 2, 2)])).toEqual(['complete 101', 'next']);
  });

  it('開いている間に送られた答案が未判定なら、進まずに読み込み直す', async () => {
    expect(await run([row(3, 2, 1)])).toEqual(['toast']);
  });
});

describe('「空欄」のページ', () => {
  const plan = (rows, written) => new Function('questionRows', 'written',
    `const rowKey = row => \`\${row.q}:\${row.entryId}\`; ${extract(blank, 'function planReview(questionRows, written)')}; return planReview(questionRows, written);`)(rows, new Set(written));
  const row = (entryId, isBlank) => ({ q: 1, entryId, isBlank });

  it('選んだ答案だけを採点に送り、未確認の残りを × にする', () => {
    expect(plan([row('a', null), row('b', null), row('c', null)], ['1:b'])).toEqual({ writtenIds: ['b'], blankIds: ['a', 'c'] });
  });

  it('× にした答案は、選び直したときだけ送る。送った答案は変えない', () => {
    expect(plan([row('a', true), row('b', true), row('c', false)], ['1:a', '1:c'])).toEqual({ writtenIds: ['a'], blankIds: [] });
  });

  it('スマートフォンでは、見分けるボタンと決めるボタンを、下に固定する', () => {
    const page = read('blank.html');
    for (const id of ['blank-empty-btn', 'blank-written-btn', 'blank-decide-btn']) expect(page).toContain(`id="${id}"`);
    expect(blank).toMatch(/getElementById\('blank-decide-btn'\)\.addEventListener\('click', \(\) => \{\s*if \(rows\[selectedIndex\]\) saveQuestion/);
  });

  it('管理者だけが開け、ほかの採点者の判定は出さない', () => {
    expect(blank).toMatch(/requireAuth\(\{ requireAdmin: true \}\)/);
    expect(blank).not.toMatch(/votes/);
  });
});
