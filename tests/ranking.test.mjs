// 成績の順位。サーバーの実コード（_shared/ranking.ts）を直接試し、管理画面（js/admin_stats.js）の同じ規則と突き合わせる。

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assignRanks, compareRank, firstHalfCount, firstHalfScoreFromAnswers, ordinal, sameRankKey, streaksFromAnswers } from '../supabase/functions/_shared/ranking.ts';

const ROOT = resolve(import.meta.dirname, '..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');

const row = (answers) => ({
  answers,
  score: answers.reduce((a, b) => a + b, 0),
  firstHalfScore: firstHalfScoreFromAnswers(answers),
  streaks: streaksFromAnswers(answers),
});
// '○○××○○' のような並びから作る
const marks = (text) => row([...text].map((c) => (c === '○' ? 1 : 0)));

describe('streaksFromAnswers', () => {
  it('最後の連続も数える', () => {
    expect(streaksFromAnswers([0, 1, 1])).toEqual([0, 2]);
    expect(streaksFromAnswers([1, 1, 1])).toEqual([3]);
    expect(streaksFromAnswers([1, 0, 1, 1, 0, 1])).toEqual([1, 2, 1]);
    expect(streaksFromAnswers([0, 0])).toEqual([0, 0, 0]);
    expect(streaksFromAnswers([])).toEqual([0]);
  });
});

describe('firstHalfCount / firstHalfScoreFromAnswers', () => {
  it('前半は問題数の半分。端数は切り捨て', () => {
    expect([100, 80, 75, 6, 5, 1, 0].map(firstHalfCount)).toEqual([50, 40, 37, 3, 2, 0, 0]);
  });

  it('前半の正解だけを数える', () => {
    expect(firstHalfScoreFromAnswers([1, 1, 0, 0, 1, 1])).toBe(2);
    expect(firstHalfScoreFromAnswers([0, 0, 0, 1, 1, 1])).toBe(0);
    expect(firstHalfScoreFromAnswers([1, 0, 1, 1, 1])).toBe(1); // 5問なら前半は2問
    expect(firstHalfScoreFromAnswers([])).toBe(0);
  });
});

describe('compareRank / assignRanks', () => {
  it('点数が高いほうが上', () => {
    expect(compareRank(row([1, 1, 0]), row([1, 0, 0]))).toBeLessThan(0);
  });

  it('同点は、連続して正解した数を、問題の順に比べ、先に長いほうが上', () => {
    const stronger = { score: 3, firstHalfScore: 2, streaks: [2, 1] };
    const weaker = { score: 3, firstHalfScore: 2, streaks: [1, 2] };
    expect(compareRank(stronger, weaker)).toBeLessThan(0);
    expect(compareRank(weaker, stronger)).toBeGreaterThan(0);
  });

  it('同点なら、連答より先に、前半の点数が高いほうが上', () => {
    const a = marks('×○○○○×○○'); // 点数6・前半3・連答 [0, 4, 2]
    const b = marks('○○×○○○○×'); // 点数6・前半3・連答 [2, 4, 0]
    const c = marks('○○○○××○○'); // 点数6・前半4・連答 [4, 0, 2]
    expect([a.score, b.score, c.score]).toEqual([6, 6, 6]);
    expect([a.firstHalfScore, b.firstHalfScore, c.firstHalfScore]).toEqual([3, 3, 4]);
    expect([a, b, c].sort(compareRank)).toEqual([c, b, a]);
  });

  it('前半の点数も同じなら、連答で決まる', () => {
    const laterStreak = marks('×○○○○×'); // 点数4・前半2・連答 [0, 4, 0]
    const earlyStreak = marks('○○×○×○'); // 点数4・前半2・連答 [2, 1, 1]
    expect(compareRank(earlyStreak, laterStreak)).toBeLessThan(0);
  });

  it('前半の点数が違えば、第1連答が長くても下になる', () => {
    const longFirst = marks('○○○×××○○○○'); // 点数7・前半3・連答 [3, 0, 0, 4]
    const moreFirstHalf = marks('○×○○○○○○××'); // 点数7・前半4・連答 [1, 6, 0, 0]
    expect(compareRank(moreFirstHalf, longFirst)).toBeLessThan(0);
    expect(sameRankKey(moreFirstHalf, longFirst)).toBe(false);
  });

  it('点数も連答もすべて同じなら同順位。次の人は、人数分を飛ばした順位になる（1, 2, 2, 4）', () => {
    const rows = [row([1, 1, 1, 1]), row([1, 1, 0, 1]), row([1, 1, 0, 1]), row([0, 0, 1, 0])].sort(compareRank);
    expect(assignRanks(rows).map((r) => r.rank)).toEqual([1, 2, 2, 4]);
    expect(sameRankKey(rows[1], rows[2])).toBe(true);
    expect(sameRankKey(rows[0], rows[1])).toBe(false);
  });

  it('1人だけなら1位。全員が0点なら全員1位', () => {
    expect(assignRanks([row([1])]).map((r) => r.rank)).toEqual([1]);
    expect(assignRanks([row([0, 0]), row([0, 0]), row([0, 0])]).map((r) => r.rank)).toEqual([1, 1, 1]);
  });

  it('同じ点数・同じ連答でも、順番が違えば別の順位（[1,0,1,1] は [1,1,0,1] より下）', () => {
    const a = row([1, 1, 0, 1]);
    const b = row([1, 0, 1, 1]);
    expect(compareRank(a, b)).toBeLessThan(0);
    expect(sameRankKey(a, b)).toBe(false);
  });
});

describe('ordinal', () => {
  it('1st 2nd 3rd 4th、11〜13 は th', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111, 112, 113].map(ordinal)).toEqual([
      '1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th', '112th', '113th',
    ]);
  });
});

describe('管理画面（js/admin_stats.js）の規則と同じ', () => {
  // 管理画面の並べ替えと順位付けの部分をソースから取り出して、サーバーの実コードと同じ結果になるか試す。
  const src = read('js/admin_stats.js');
  const sortStart = src.indexOf('results.sort((a, b) => {');
  const sortEnd = src.indexOf('});', src.indexOf('return 0;', sortStart)) + 3;
  const sortCode = src.slice(sortStart, sortEnd);
  const rankStart = src.indexOf('let currentRank = 1;');
  const rankEnd = src.indexOf('const streakCols', rankStart);
  const rankLoop = src.slice(rankStart, rankEnd).replace('results.forEach((r, idx) => {', 'results.forEach((r, idx) => { r.__idx = idx;');

  function clientRanks(rows) {
    const results = rows.map((r) => ({ ...r }));
    new Function('results', sortCode)(results);
    // ranks を集める簡易版（取り出した規則と同じ式）
    const fn = new Function('results', `${rankStart >= 0 ? 'let currentRank = 1;' : ''}
      const out = [];
      results.forEach((r, idx) => {
        if (idx > 0) {
          const prev = results[idx - 1];
          const same = prev.score === r.score && prev.firstHalfScore === r.firstHalfScore && JSON.stringify(prev.streaks) === JSON.stringify(r.streaks);
          if (!same) currentRank = idx + 1;
        }
        out.push(currentRank);
      });
      return { results, ranks: out };`);
    return fn(results);
  }

  it('管理画面のコードに、期待する並べ替えと順位付けの式がある（ソースの形が変わったら、この突き合わせを見直す）', () => {
    expect(sortCode).toMatch(/b\.score !== a\.score\) return b\.score - a\.score/);
    expect(sortCode).toMatch(/b\.firstHalfScore !== a\.firstHalfScore\) return b\.firstHalfScore - a\.firstHalfScore/);
    expect(src).toMatch(/const firstHalfCount = Math\.floor\(totalQuestions \/ 2\)/);
    expect(sortCode).toMatch(/if \(sa !== sb\) return sb - sa/);
    expect(rankLoop).toMatch(/prev\.firstHalfScore === r\.firstHalfScore && JSON\.stringify\(prev\.streaks\) === JSON\.stringify\(r\.streaks\)/);
    expect(rankLoop).toMatch(/if \(!same\) currentRank = idx \+ 1/);
  });

  it('ランダムな答えの並びで、サーバーと管理画面の順位が一致する', () => {
    let seed = 12345;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let trial = 0; trial < 200; trial += 1) {
      const questions = 1 + Math.floor(rnd() * 12);
      const people = 1 + Math.floor(rnd() * 15);
      const rows = Array.from({ length: people }, () => row(Array.from({ length: questions }, () => (rnd() < 0.55 ? 1 : 0))));
      const server = assignRanks([...rows].sort(compareRank));
      const client = clientRanks(rows);
      expect(client.ranks, `trial ${trial}`).toEqual(server.map((r) => r.rank));
      expect(client.results.map((r) => r.answers.join('')), `trial ${trial}`).toEqual(server.map((r) => r.answers.join('')));
    }
  });
});

describe('成績照会（disclose-result）の母集団と順位', () => {
  const fn = read('supabase/functions/disclose-result/index.ts');

  it('順位づけは共通の部品を使い、自前の式を持たない', () => {
    expect(fn).toMatch(/import \{ assignRanks, compareRank, firstHalfScoreFromAnswers, ordinal, streaksFromAnswers \} from '\.\.\/_shared\/ranking\.ts'/);
    expect(fn).toMatch(/firstHalfScore = firstHalfScoreFromAnswers\(answers\)/);
    expect(fn).not.toMatch(/function (streaksFromAnswers|compareRank|sameRankKey|ordinal)\(/);
  });

  it('母集団は、当日受付を済ませた人だけ。本人が受付前なら対象外', () => {
    expect(fn).toMatch(/\.eq\('checked_in', true\)/);
    expect(fn).toMatch(/authEntry\.checked_in !== true/);
  });
});

describe('採点済みPDF（js/admin_graded_pdf.js）にも前半の点数を出す', () => {
  const pdf = read('js/admin_graded_pdf.js');

  it('前半の範囲は、順位と同じ（問題数の半分。端数は切り捨て）', () => {
    expect(pdf).toMatch(/const firstHalfCount = Math\.floor\(totalQuestions \/ 2\)/);
    expect(pdf).toMatch(/answers\.slice\(0, firstHalfCount\)\.reduce\(\(a, b\) => a \+ b, 0\)/);
  });

  it('点数の次に、前半の点数を書く', () => {
    expect(pdf).toMatch(/Score: \$\{result\.score\}  \|  First half: \$\{result\.firstHalfScore\}  \|  Streak 1:/);
  });
});
