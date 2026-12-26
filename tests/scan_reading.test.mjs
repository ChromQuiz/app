import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));

function loadScanReading() {
  const src = readFileSync(join(__dirname, '../js/scan_reading.js'), 'utf8');
  const module = { exports: {} };
  const fn = new Function('module', 'exports', 'globalThis', src + '; return module.exports;');
  return fn(module, module.exports, {});
}

const R = loadScanReading();

// 印刷された数字ぶんの濃さ(行ごとに少しずつ違う)に、塗った列だけ濃さを足す
const PRINTED = [12, 6, 10, 10, 9, 11, 13, 7, 14, 12];
function row(filled = [], ink = 140) {
  return PRINTED.map((v, col) => (filled.includes(col) ? v + ink : v));
}

describe('resolveMarkerPoints', () => {
  const corners = { 0: { x: 30, y: 40 }, 1: { x: 1100, y: 60 }, 2: { x: 10, y: 1560 }, 3: { x: 1080, y: 1580 } };

  it('uses all four markers as found', () => {
    const r = R.resolveMarkerPoints(corners);
    expect(r).toMatchObject({ ok: true, foundCount: 4, inferredId: null });
    expect(r.points).toEqual([corners[0], corners[1], corners[2], corners[3]]);
  });

  it('infers a missing corner as a parallelogram (tilted page)', () => {
    for (const missing of [0, 1, 2, 3]) {
      const map = { ...corners };
      delete map[missing];
      const r = R.resolveMarkerPoints(map);
      expect(r.ok).toBe(true);
      expect(r.inferredId).toBe(missing);
      expect(r.points[missing].x).toBeCloseTo(corners[missing].x, 0);
      expect(r.points[missing].y).toBeCloseTo(corners[missing].y, 0);
    }
  });

  it('refuses with two or fewer markers instead of guessing', () => {
    expect(R.resolveMarkerPoints({ 0: corners[0], 3: corners[3] })).toMatchObject({ ok: false, foundCount: 2 });
    expect(R.resolveMarkerPoints({})).toMatchObject({ ok: false, foundCount: 0 });
    expect(R.resolveMarkerPoints({ 0: corners[0], 1: { x: NaN, y: 1 }, 2: corners[2], 3: corners[3] })).toMatchObject({ ok: true, inferredId: 1 });
  });
});

describe('decideEntryNumber', () => {
  it('reads three filled digits', () => {
    expect(R.decideEntryNumber([row([1]), row([2]), row([3])])).toEqual({ ok: true, number: 123 });
    expect(R.decideEntryNumber([row([0]), row([0]), row([7])])).toEqual({ ok: true, number: 7 });
  });

  it('treats blank leading digits as zero instead of the darkest printed digit', () => {
    expect(R.decideEntryNumber([row(), row(), row([7])])).toEqual({ ok: true, number: 7 });
    expect(R.decideEntryNumber([row(), row([1]), row([2])])).toEqual({ ok: true, number: 12 });
  });

  it('rejects a blank lower digit, a blank sheet and 000', () => {
    expect(R.decideEntryNumber([row([1]), row(), row([3])])).toMatchObject({ ok: false, reason: expect.stringContaining('十の位が塗られていません') });
    expect(R.decideEntryNumber([row([1]), row([2]), row()])).toMatchObject({ ok: false, reason: expect.stringContaining('一の位が塗られていません') });
    expect(R.decideEntryNumber([row(), row(), row()])).toMatchObject({ ok: false, reason: '受付番号が塗られていません' });
    expect(R.decideEntryNumber([row([0]), row([0]), row([0])])).toMatchObject({ ok: false });
  });

  it('rejects double marks and faint marks', () => {
    expect(R.decideEntryNumber([row([0]), row([0]), row([2, 5])])).toMatchObject({ ok: false, reason: expect.stringContaining('2つ以上') });
    expect(R.decideEntryNumber([row([0]), row([0]), row([4], 25)])).toMatchObject({ ok: false, reason: expect.stringContaining('薄く') });
  });

  it('accepts a light but clear mark', () => {
    expect(R.decideEntryNumber([row([0]), row([0]), row([4], 45)])).toEqual({ ok: true, number: 4 });
  });

  it('is not fooled by an overall darker scan', () => {
    const dark = r => r.map(v => v + 60);
    expect(R.decideEntryNumber([dark(row()), dark(row([3])), dark(row([9]))])).toEqual({ ok: true, number: 39 });
  });

  it('needs exactly three rows', () => {
    expect(R.decideEntryNumber([row([1]), row([2])])).toMatchObject({ ok: false });
  });
});

describe('pickMarkerCenters', () => {
  const square = (id, x, y, s) => ({ id, corners: [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }] });

  it('keeps the largest marker when an id is found twice', () => {
    const map = R.pickMarkerCenters([square(0, 500, 500, 8), square(0, 20, 20, 60), square(3, 1000, 1500, 60)]);
    expect(map[0]).toEqual({ x: 50, y: 50 });
    expect(map[3]).toEqual({ x: 1030, y: 1530 });
  });

  it('keeps positions already found and ignores ids outside 0-3', () => {
    const map = R.pickMarkerCenters([square(0, 0, 0, 100), square(7, 0, 0, 100)], { 0: { x: 1, y: 2 } });
    expect(map).toEqual({ 0: { x: 1, y: 2 } });
  });
});

describe('closeThinLines', () => {
  // 白地に、太さ2pxの黒い線と、20pxの黒い四角
  function image(w, h) {
    const data = new Uint8ClampedArray(w * h * 4).fill(255);
    const paint = (x0, y0, x1, y1) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * w + x) * 4; data[i] = data[i + 1] = data[i + 2] = 0; } };
    paint(0, 30, w, 32);
    paint(10, 5, 30, 25);
    return { width: w, height: h, data };
  }
  const at = (img, x, y) => img.data[(y * img.width + x) * 4];

  it('removes lines thinner than the radius but keeps solid areas', () => {
    const src = image(60, 50);
    const out = R.closeThinLines(src, 2);
    expect(at(out, 45, 31)).toBe(255);   // 線は消える
    expect(at(out, 20, 15)).toBe(0);     // 四角は残る
    expect(at(out, 12, 7)).toBe(0);      // 四角の端も残る
    expect(at(src, 45, 31)).toBe(0);     // 元の画像は変えない
    expect(out.data.length).toBe(src.data.length);
  });
});

describe('renderScaleFor', () => {
  it('keeps the usual scale for A4 PDFs', () => {
    expect(R.renderScaleFor(595.28, 841.89, 1.9)).toBeCloseTo(1.9, 5);
  });

  it('normalises photo PDFs of other sizes to the same width', () => {
    expect(1850.7 * R.renderScaleFor(1850.7, 2665.42, 1.9)).toBeCloseTo(595.28 * 1.9, 3);
    expect(252 * R.renderScaleFor(252, 360, 1.9)).toBeCloseTo(595.28 * 1.9, 3);
    expect(R.renderScaleFor(842, 595, 1.9)).toBeCloseTo(1.9, 2);   // 横向きのページは短い辺でそろえる
  });

  it('falls back to the base scale for unknown sizes', () => {
    expect(R.renderScaleFor(0, 0, 1.9)).toBe(1.9);
    expect(R.renderScaleFor(undefined, 100, 1.9)).toBe(1.9);
  });
});

describe('page orientation', () => {
  const upright = [{ x: 10, y: 10 }, { x: 90, y: 10 }, { x: 10, y: 190 }, { x: 90, y: 190 }];
  const rotateAll = (points, width, height, turns) => points.map(p => R.rotatePoint(p, width, height, turns));

  it('leaves an upright page as it is', () => {
    expect(R.quarterTurns(upright)).toBe(0);
  });

  it('turns pages scanned at 90, 180 and 270 degrees back upright', () => {
    for (const turned of [1, 2, 3]) {
      const scanned = rotateAll(upright, 100, 200, turned);
      const [width, height] = turned % 2 ? [200, 100] : [100, 200];
      const turns = R.quarterTurns(scanned);
      expect(turns).toBe(4 - turned);
      expect(rotateAll(scanned, width, height, turns)).toEqual(upright);
    }
  });
});
