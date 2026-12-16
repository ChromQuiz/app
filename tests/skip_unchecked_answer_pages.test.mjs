import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const src = readFileSync(resolve(import.meta.dirname, '..', 'js/admin_prep.js'), 'utf8');

describe('答案の取り込み: 当日受付の前の人・キャンセルした人の用紙', () => {
  it('受付の前でも、エントリーが有効(registered / late)なら取り込む。キャンセル済み・キャンセル待ちだけ飛ばして理由を知らせる', () => {
    const check = src.indexOf("pageEntry.checked_in !== true && !['registered', 'late'].includes(pageEntry.status)");
    const skip = src.indexOf('はキャンセル済み、またはキャンセル待ちのため、取り込みませんでした');
    const save = src.indexOf('seenEntryNumbers.set(entryNumber, i)');
    expect(check).toBeGreaterThan(-1);
    expect(skip).toBeGreaterThan(check);
    expect(save).toBeGreaterThan(skip);
    expect(src).not.toContain('受付が済んでいないため、取り込みませんでした');
  });
});
