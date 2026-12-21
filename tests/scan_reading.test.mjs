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
