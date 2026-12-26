// 空欄の判定(js/blank_detector.js)。合成した解答欄で、書き込みの有無を見分けることを確かめる。
// 実際のスキャンでの精度は、ここでは確かめられない(docs/known_limitations.md)。

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (p) => readFileSync(resolve(import.meta.dirname, '..', p), 'utf8');
const window = {};
new Function('window', read('js/blank_detector.js'))(window);
const D = window.CIQBlankDetector;

const PX = 1.9 * 72 / 25.4;   // 読み込み時の解像度(px/mm)
const W = Math.round(50 * PX), H = Math.round(30 * PX);
const region = { x: Math.round(5 * PX), y: Math.round(5 * PX), w: Math.round(36 * PX), h: Math.round(13 * PX) };

function sheet(paper = 250, noise = 0) {
  const data = new Uint8ClampedArray(W * H * 4);
  let seed = 7;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let i = 0; i < W * H; i++) {
    const v = paper + (random() - 0.5) * 2 * noise;
    data.set([v, v, v, 255], i * 4);
  }
  return { data, width: W, height: H };
}
// 解答欄の左上からの mm で、四角を塗る
function fill(image, xMm, yMm, wMm, hMm, value) {
  for (let y = Math.round(region.y + yMm * PX); y < Math.round(region.y + (yMm + hMm) * PX); y++) {
    for (let x = Math.round(region.x + xMm * PX); x < Math.round(region.x + (xMm + wMm) * PX); x++) {
      image.data.set([value, value, value], (y * W + x) * 4);
    }
  }
}
function printed(image, shift = 0) {
  fill(image, shift, shift, 36, 0.2, 40);
  fill(image, shift, 13 + shift, 36, 0.2, 40);
  fill(image, shift, shift, 0.2, 13, 40);
  fill(image, 36 + shift, shift, 0.2, 13, 40);
  fill(image, 2 + shift, 1.9 + shift, 4.3, 2.1, 50);   // 問題番号(3桁)
  return image;
}
const isBlank = (image) => D.detect(image, { q1: region }).blankCells.questions.includes('q1');

describe('空欄と判定する', () => {
  it('枠線と問題番号だけの解答欄', () => expect(isBlank(printed(sheet()))).toBe(true));
  it('用紙の位置が、少しずれている', () => {
    expect(isBlank(printed(sheet(), 0.7))).toBe(true);
    expect(isBlank(printed(sheet(), -0.7))).toBe(true);
  });
  it('地色が灰色・読み取りのざらつきがある', () => expect(isBlank(printed(sheet(205, 12)))).toBe(true));
  it('小さなごみが散っている', () => {
    const image = printed(sheet());
    for (let i = 0; i < 12; i++) fill(image, 9 + i * 2, 3 + (i % 4) * 2, 0.3, 0.3, 60);
    expect(isBlank(image)).toBe(true);
  });
});

describe('空欄と判定しない', () => {
  it('短い横棒「一」・縦棒「1」', () => {
    const one = printed(sheet()); fill(one, 15, 6, 4, 0.4, 90);
    const bar = printed(sheet()); fill(bar, 18, 4, 0.4, 4, 90);
    expect(isBlank(one)).toBe(false);
    expect(isBlank(bar)).toBe(false);
  });
  it('薄い鉛筆', () => {
    const image = printed(sheet(245, 6)); fill(image, 12, 5, 6, 0.4, 195);
    expect(isBlank(image)).toBe(false);
  });
  it('灰色の紙に書いた答え', () => {
    const image = printed(sheet(205, 10)); fill(image, 12, 5, 6, 0.4, 130);
    expect(isBlank(image)).toBe(false);
  });
  it('大きくずれて、枠線が内側に入っている(位置を信用できない)', () => expect(isBlank(printed(sheet(), 2))).toBe(false));
  it('解答欄が用紙の外・大きさがない・紙が暗い', () => {
    const image = printed(sheet());
    expect(D.measureInk(image, { ...region, x: W - 20 })).toBeNull();
    expect(D.measureInk(image, { x: 0, y: 0, w: 0, h: 0 })).toBeNull();
    expect(isBlank(sheet(80))).toBe(false);
  });
});

describe('読み込みでの保存', () => {
  const prep = read('js/admin_prep.js');
  it('番号を読めなかったページは、判定の前に飛ばす', () => {
    expect(prep.indexOf('skipPage(entryReading.reason)')).toBeGreaterThan(0);
    expect(prep.indexOf('skipPage(entryReading.reason)')).toBeLessThan(prep.indexOf('CIQBlankDetector.detect('));
  });
  it('マーカーを補ったページ(4つそろわない)は、位置がずれることがあるので判定しない', () => {
    expect(prep).toMatch(/let blankCells = null;\s*if \(markerPoints\.foundCount === 4\) \{\s*const detected = CIQBlankDetector\.detect\(/);
  });
  it('縮小・圧縮の前に判定し、答案の記録に保存する', () => {
    expect(prep.indexOf('CIQBlankDetector.detect(')).toBeLessThan(prep.indexOf('pageBlob = await canvasToBlob'));
    expect(prep).toContain('blankCells: answer.blankCells');
    expect(read('js/supabase_api.js')).toContain('record.cellGeneration, record.blankCells)');
  });
  it('admin.html で読み込んでいる', () => expect(read('admin.html')).toContain('js/blank_detector.js?v='));
});
