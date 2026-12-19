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
    expect(card).toMatch(/drawValue\(ctx, rank, RANK\.x, RANK\.y, size\)/);
    expect(card).toMatch(/drawValue\(ctx, score, SCORE\.x, SCORE\.y, subSize\)/);
    expect(card).toMatch(/drawValue\(ctx, firstHalfScore, FIRST_HALF\.x, FIRST_HALF\.y, subSize\)/);
    expect(card).not.toMatch(/streak/i);
  });

  it('順位の大きさは全員同じ。1〜199位でいちばん幅の広い順位が入る大きさで固定し、得点・前半はその比で決める', () => {
    expect(card).toMatch(/const RANK_LIMIT = 199;/);
    expect(card).toMatch(/for \(let n = 1; n <= RANK_LIMIT; n \+= 1\)/);
    expect(card).toMatch(/const subSize = Math\.round\(size \* SUB_SCALE\)/);
    expect(card).not.toMatch(/ownRankSize/);
  });

  it('序数（st / nd / rd / th）は上付きにせず数字と同じ大きさで並べ、影は付けない', () => {
    expect(card).not.toMatch(/SUFFIX_RAISE|splitOrdinal/);
    expect(card).not.toMatch(/shadow/i);
    expect(card).toMatch(/ctx\.fillText\(String\(value \?\? '-'\), cx, baseline\)/);
  });

  it('数字のフォントは同梱した Barlow Condensed（ライセンスも同梱）。読めなければ端末のフォント', () => {
    expect(card).toMatch(/const FONT_URL = 'fonts\/BarlowCondensed-ExtraBold-latin\.woff2'/);
    expect(existsSync(resolve(ROOT, 'fonts/BarlowCondensed-ExtraBold-latin.woff2'))).toBe(true);
    expect(read('fonts/BarlowCondensed-OFL.txt')).toContain('SIL Open Font License');
    expect(card).toMatch(/"SF Pro Display", -apple-system/);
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

  it('サーバーの前半の得点を使い、順位は序数（disc.rank）で画像に書く', () => {
    expect(my).toMatch(/disc\.firstHalfScore/);
    expect(my).toMatch(/const rankOrdinal = disc\.rank \|\| String\(rank\)/);
    expect(my).toMatch(/ShareCard\.generate\(\{ rank: rankOrdinal, score, firstHalfScore: firstHalf \}\)/);
    expect(read('supabase/functions/disclose-result/index.ts')).toMatch(/firstHalfScore: own\.firstHalfScore/);
  });

  it('共有・保存のボタンは、ほかの欄と同じボタン（文字つき）', () => {
    expect(html).toMatch(/class="btn secondary" id="share-main-btn">\s*<span data-icon="share-from-square" aria-hidden="true"><\/span> 共有する/);
    expect(html).toMatch(/class="btn secondary" id="share-download-btn">\s*<span data-icon="download" aria-hidden="true"><\/span> 画像を保存/);
  });
});

describe('成績照会は最初から画像を出す（js/my.js）', () => {
  const my = readFileSync(new URL('../js/my.js', import.meta.url), 'utf8');
  it('照会期間中なら、ログイン後に一度だけ自動で取りに行く', () => {
    expect(my).toMatch(/if \(myCapabilities\.disclosureOpen && !resultRequested\) \{\s*resultRequested = true;\s*viewResult\(\);/);
  });
  it('ログアウトで取り直せる状態に戻す', () => {
    expect(my).toMatch(/function logout\(\)[\s\S]*?resultRequested = false;[\s\S]*?showAuth\(\);/);
  });
  it('共有文の感嘆符は画像に合わせて1つ', () => {
    expect(my).toContain('に参加しました！`');
    expect(my).not.toContain('しました！！');
  });
});
