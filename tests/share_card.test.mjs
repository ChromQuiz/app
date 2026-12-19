// 成績照会の共有カード: 用意した画像(assets/share_card.jpg)に、順位・得点・前半の得点だけを書き込む。
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');
const card = read('js/share_card.js');
const my = read('js/my.js');
const html = read('my.html');

describe('共有カード（js/share_card.js）', () => {
  it('同じ場所に置いた画像を使う（外部の画像を読まない。キャンバスが汚れず、保存・共有できる）', () => {
    expect(card).toMatch(/const TEMPLATE_URL = 'assets\/share_card\.jpg\?v=\d+'/);
    expect(existsSync(resolve(ROOT, 'assets/share_card.jpg'))).toBe(true);
    expect(card).not.toMatch(/https?:\/\//);
  });

  it('書き込むのは、順位・得点・前半の3つだけ（連答は出さない）', () => {
    expect(card).toMatch(/drawNumber\(ctx, FIELDS\.rank, rank\)/);
    expect(card).toMatch(/drawNumber\(ctx, FIELDS\.score, score\)/);
    expect(card).toMatch(/drawNumber\(ctx, FIELDS\.firstHalf, firstHalfScore\)/);
    expect(card).not.toMatch(/streak/i);
  });

  it('桁が多いときは、欄からはみ出さないよう小さくする', () => {
    expect(card).toMatch(/if \(width > field\.maxWidth\)/);
  });
});

describe('成績照会の欄（my.html / js/my.js）', () => {
  it('見出しは「成績照会」', () => {
    expect(html).toContain('<h2 id="result-heading">成績照会</h2>');
  });

  it('画像の外に、順位・点数・連答を重ねて出さない', () => {
    for (const id of ['result-name', 'result-rank', 'result-score', 'result-streaks']) {
      expect(html, id).not.toContain(`id="${id}"`);
      expect(my, id).not.toContain(`'${id}'`);
    }
  });

  it('画像には、読み上げ用に同じ内容を添える。作れなかったときは文字で出す', () => {
    expect(my).toMatch(/img\.alt = `成績：順位 \$\{rank\}位、得点 \$\{score\}点、前半 \$\{firstHalf\}点`/);
    expect(my).toMatch(/fallback\.textContent = `順位 \$\{rank\}位/);
  });

  it('サーバーの前半の得点を使う', () => {
    expect(my).toMatch(/disc\.firstHalfScore/);
    expect(read('supabase/functions/disclose-result/index.ts')).toMatch(/firstHalfScore: own\.firstHalfScore/);
  });

  it('共有・保存のボタンは、ほかの欄と同じボタン（文字つき）', () => {
    expect(html).toMatch(/class="btn secondary" id="share-main-btn">\s*<span data-icon="share-from-square" aria-hidden="true"><\/span> 共有する/);
    expect(html).toMatch(/class="btn secondary" id="share-download-btn">\s*<span data-icon="download" aria-hidden="true"><\/span> 画像を保存/);
  });
});
