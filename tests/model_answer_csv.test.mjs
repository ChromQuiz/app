import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// admin_scan.js から parseCsvRows と parseModelAnswerCsv だけを取り出して調べる。
const source = readFileSync(new URL('../js/admin_scan.js', import.meta.url), 'utf8');
const pick = name => source.match(new RegExp(`        function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n        \\}`))[0];
const parseModelAnswerCsv = new Function(`${pick('parseCsvRows')}\n${pick('parseModelAnswerCsv')}\nreturn parseModelAnswerCsv;`)();
const read = text => parseModelAnswerCsv(text, 100, '/');

describe('模範解答CSVの読み込み', () => {
  it('セルの中の改行で次の問題にずれない(番号あり)', () => {
    const rows = read('1,"東京\n都",トーキョー\n2,大阪,\n3,"名古屋","なごや\nナゴヤ"\n');
    expect(rows).toEqual([
      { q: 1, answer: '東京 都', altAnswers: ['トーキョー'] },
      { q: 2, answer: '大阪', altAnswers: [] },
      { q: 3, answer: '名古屋', altAnswers: ['なごや', 'ナゴヤ'] },
    ]);
  });

  it('番号なしでも、セルの中の改行で行の順がずれない', () => {
    const rows = read('"りんご\r\nアップル",林檎/リンゴ\r\nみかん,\r\n');
    expect(rows).toEqual([
      { q: 1, answer: 'りんご アップル', altAnswers: ['林檎', 'リンゴ'] },
      { q: 2, answer: 'みかん', altAnswers: [] },
    ]);
  });

  it('引用符の中のカンマと "" を値として読む', () => {
    expect(read('1,"A, B","say ""hi"""')).toEqual([{ q: 1, answer: 'A, B', altAnswers: ['say "hi"'] }]);
  });

  it('先頭の BOM を外して番号を読む', () => {
    expect(read('\uFEFF5,答え')).toEqual([{ q: 5, answer: '答え', altAnswers: [] }]);
  });

  it('空の行は飛ばし、範囲外の番号は使わない', () => {
    expect(read('\n1,a\n\n101,b\n0,c\n')).toEqual([{ q: 1, answer: 'a', altAnswers: [] }]);
  });
});
