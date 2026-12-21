// 答案の読み取りの判定(四隅のマーカーと受付番号のマーク)。画面や Canvas に触らない純粋な処理。
// admin_prep.js が使う。判定に自信がないときは、推測で番号を作らずに理由を返す(別人の答案として保存しないため)。
(function attachScanReading(root) {
    // マーカーの id は 0:左上 1:右上 2:左下 3:右下。対角の組は 0-3 と 1-2。
    const OPPOSITE = { 0: 3, 3: 0, 1: 2, 2: 1 };

    // 見つかったマーカーの中心(画像のピクセル座標)から、四隅の点を返す。
    // 4個: そのまま。3個: 残りの1個を平行四辺形として補う(斜めに置いた紙でも、紙が平らなら合う)。
    // 2個以下: 位置を決められないので ok: false。
    // 以前は見つからない隅に用紙のミリ座標をそのまま入れていて、変換が壊れて違う番号を読んでいた。
    function resolveMarkerPoints(markerMap) {
        const map = markerMap || {};
        const found = [0, 1, 2, 3].filter(id => isPoint(map[id]));
        if (found.length < 3) return { ok: false, foundCount: found.length, points: null, inferredId: null };
        const points = [0, 1, 2, 3].map(id => (isPoint(map[id]) ? { x: map[id].x, y: map[id].y } : null));
        let inferredId = null;
        if (found.length === 3) {
            inferredId = [0, 1, 2, 3].find(id => !isPoint(map[id]));
            const opposite = points[OPPOSITE[inferredId]];
            const [a, b] = [0, 1, 2, 3].filter(id => id !== inferredId && id !== OPPOSITE[inferredId]).map(id => points[id]);
            points[inferredId] = { x: a.x + b.x - opposite.x, y: a.y + b.y - opposite.y };
        }
        return { ok: true, foundCount: found.length, points, inferredId };
    }

    function isPoint(p) {
        return !!p && Number.isFinite(p.x) && Number.isFinite(p.y);
    }

    // 受付番号のマーク欄を読む。rows は桁ごと(百・十・一の順)に、0〜9 の各マークの濃さ(0〜255)。
    // 1桁の判定: いちばん濃いマークが、その行のふつうの濃さ(中央値)よりはっきり濃く、
    // 2番目に濃いマークとも差があるときだけ、その数字とする。
    // 上の桁が空欄(どれも塗られていない)なら 0 とみなす(「7」だけ塗った用紙を 007 と読む)。
    // 下の桁の空欄・二重塗り・判別できない濃さは、番号を作らずに理由を返す。
    const MIN_FILL_GAP = 35;        // 塗ったマークと、その行のふつうの濃さとの差の下限
    const MAX_SECOND_RATIO = 0.5;   // 2番目に濃いマークは、差がこの割合以下でなければ二重塗りとみなす
    const BLANK_GAP = 20;           // これより差が小さい行は、空欄とみなす

    function readDigitRow(darkness) {
        const values = darkness.map((value, col) => ({ col, value: Number(value) || 0 }));
        if (values.length < 2) return { kind: 'unclear' };
        const sorted = [...values].sort((a, b) => b.value - a.value);
        const median = medianOf(values.map(v => v.value));
        const gap = sorted[0].value - median;
        const secondGap = sorted[1].value - median;
        if (gap < BLANK_GAP) return { kind: 'blank' };
        if (gap < MIN_FILL_GAP) return { kind: 'unclear' };
        if (secondGap > gap * MAX_SECOND_RATIO) return { kind: 'double', cols: [sorted[0].col, sorted[1].col] };
        return { kind: 'digit', digit: sorted[0].col };
    }

    function medianOf(list) {
        const s = [...list].sort((a, b) => a - b);
        const mid = Math.floor(s.length / 2);
        return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
    }

    const PLACE_NAMES = ['百の位', '十の位', '一の位'];

    function decideEntryNumber(rows) {
        const results = (rows || []).map(readDigitRow);
        if (results.length !== 3) return { ok: false, reason: '受付番号の欄を読み取れませんでした' };
        let number = 0;
        let leading = true;
        for (let i = 0; i < results.length; i++) {
            const r = results[i];
            const place = PLACE_NAMES[i];
            if (r.kind === 'blank' && leading && i < results.length - 1) continue;
            if (r.kind === 'digit') {
                leading = false;
                number = number * 10 + r.digit;
                continue;
            }
            if (r.kind === 'blank') {
                if (i === results.length - 1 && leading) return { ok: false, reason: '受付番号が塗られていません' };
                return { ok: false, reason: `受付番号の${place}が塗られていません` };
            }
            if (r.kind === 'double') return { ok: false, reason: `受付番号の${place}が2つ以上塗られています(${r.cols.join('と')})` };
            return { ok: false, reason: `受付番号の${place}の塗りが薄く、読み取れませんでした` };
        }
        // 上の桁をすべて飛ばしたとき(十・百が空欄)、number は一の位だけになっている
        if (number <= 0) return { ok: false, reason: '受付番号が 000 になっています' };
        return { ok: true, number };
    }

    const api = { resolveMarkerPoints, readDigitRow, decideEntryNumber, MIN_FILL_GAP, BLANK_GAP, MAX_SECOND_RATIO };
    root.CIQScanReading = api;
    if (typeof window !== 'undefined') window.CIQScanReading = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
