import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = path => readFileSync(resolve(import.meta.dirname, '..', path), 'utf8');
const question = read('js/question.js');
const api = read('js/supabase_api.js');
const judge = read('js/judge.js');
const sql = read('supabase/migrations/202612260001_blank_answers.sql');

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
  it('管理画面と採点ボードのメニューから、役割に関係なく開ける', () => {
    for (const page of ['admin.html', 'judge.html']) {
      expect(read(page)).toMatch(/<button class="menu-item" data-nav-target="question\.html\?blank">[\s\S]{0,90}空欄/);
    }
  });

  it('必要人数がそろっているときは、別の問題へ移らずに知らせる', () => {
    const full = question.slice(question.indexOf('if (isQuestionFullError(e) && isBlankMode)'));
    expect(full.slice(0, full.indexOf('return;'))).not.toContain('navigateToNextScoringQuestion');
  });
});

describe('採点画面', () => {
  it('通常の採点では空欄を除き、「空欄」では空欄だけを出す', () => {
    expect(question).toMatch(/cardsResult\.value\.filter\(card => card\.isBlank === isBlankMode\)/);
  });

  it('全員が空欄の問題は、完了にして次へ進む', () => {
    expect(question).toMatch(/if \(hasOnlyBlanks\) \{[\s\S]*?completeQuestionScoring\(projectId, slotQuestion\);\s*await navigateToNextScoringQuestion/);
  });

  it('残りに × を付ける前に、保存中の判定を待つ', () => {
    expect(question).toMatch(/await Promise\.all\(inFlightMarks\);[\s\S]*?setBlankVotesWrong/);
  });

  it('空欄の印を、答案と一緒に保存する', () => {
    expect(api).toMatch(/blankCells: blankCells \|\| null/);
  });
});

describe('データベースの権限', () => {
  it('新しい関数は、匿名では呼べない', () => {
    for (const name of ['is_blank_cell', 'blank_cell_rows', 'scoring_slot', 'list_question_answer_cards',
      'list_blank_summary', 'set_blank_votes_wrong', 'question_confirmation_rows', 'list_question_confirmation']) {
      expect(sql, name).toMatch(new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public, anon`));
      expect(sql, name).not.toMatch(new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to [^;]*anon`));
    }
  });
});

describe('次の問題へ進むカード', () => {
  // question.js から goToNextQuestion を取り出し、保存中の判定・未採点・完了の順序を確かめる
  const run = async ({ scores, inFlight = [], completed = false }) => {
    const calls = [];
    const body = extract(question, 'async function goToNextQuestion()');
    const deps = {
      inFlightMarks: inFlight,
      answerCards: Object.keys(scores).map(entryId => ({ entryId })),
      myScores: scores,
      selectCard: index => calls.push(`select ${index}`),
      CIQSupabaseAPI: { completeQuestionScoring: async () => { calls.push('complete'); } },
      navigateToNextScoringQuestion: async () => { calls.push('next'); },
      showToast: () => calls.push('toast'), errorDetail: String, projectId: 'p', slotQuestion: 1,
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
    isCompleted: false, blankNavBusy: false, nextQuestionBusy: false,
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

describe('「残りを×にして次へ」', () => {
  it('保存に失敗した判定を、× に変えない', async () => {
    const calls = [];
    const myScores = { a: 'correct', b: null };
    const deps = {
      inFlightMarks: [Promise.resolve().then(() => { myScores.a = null; })], myScores, answerCards: [{ entryId: 'a' }, { entryId: 'b' }],
      updateBlankNav: () => {}, renderGrid: () => {}, showToast: () => {}, errorDetail: String, refreshVotes: async () => {},
      getNextBlankQuestion: () => 0, openBlankQuestion: () => {}, navigateToNextScoringQuestion: async () => calls.push('next'),
      CIQSupabaseAPI: {
        setBlankVotesWrong: async (_p, _q, ids) => calls.push(`wrong ${ids}`),
        listBlankSummary: async () => [], completeQuestionScoring: async () => calls.push('complete'),
      },
      projectId: 'p', currentQ: 1, slotQuestion: 101, blankNavBusy: false, isCompleted: false,
    };
    const body = extract(question, 'async function finishBlankQuestion()');
    await new Function(...Object.keys(deps), `${body}; return finishBlankQuestion();`)(...Object.values(deps));
    expect(calls).toEqual([]);
  });
});
