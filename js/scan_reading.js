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

    // 正しい向きにするために、右へ90度ずつ何回まわすか。points は resolveMarkerPoints の四隅(左上・右上・左下・右下)
    function quarterTurns(points) {
        const dx = points[1].x - points[0].x, dy = points[1].y - points[0].y;
        if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 0 : 2;
        return dy > 0 ? 3 : 1;
    }

    // 幅 width・高さ height の画像を右へ90度ずつ turns 回まわしたとき、点が移る先
    function rotatePoint(point, width, height, turns) {
        if (turns === 1) return { x: height - point.y, y: point.x };
        if (turns === 2) return { x: width - point.x, y: height - point.y };
        if (turns === 3) return { x: point.y, y: width - point.x };
        return { x: point.x, y: point.y };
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

    // 見つかったマーカー(AR.Detector の結果)から、id 0〜3 ごとに中心を1つ選ぶ。
    // 同じ id が複数見つかったときは、いちばん大きいもの(印刷したマーカー)を使い、小さな誤検出は捨てる。
    function pickMarkerCenters(markers, into) {
        const best = {};
        for (const m of markers || []) {
            if (!(m && m.id >= 0 && m.id <= 3 && Array.isArray(m.corners) && m.corners.length === 4)) continue;
            const area = polygonArea(m.corners);
            if (!best[m.id] || area > best[m.id].area) best[m.id] = { area, corners: m.corners };
        }
        const map = into || {};
        for (const id of Object.keys(best)) {
            if (map[id]) continue;   // 先に見つかった(加工していない画像の)位置を優先する
            const c = best[id].corners;
            map[id] = { x: (c[0].x + c[1].x + c[2].x + c[3].x) / 4, y: (c[0].y + c[1].y + c[2].y + c[3].y) / 4 };
        }
        return map;
    }

    function polygonArea(pts) {
        let s = 0;
        for (let i = 0; i < pts.length; i++) {
            const a = pts[i], b = pts[(i + 1) % pts.length];
            s += a.x * b.y - b.x * a.y;
        }
        return Math.abs(s) / 2;
    }

    // 細い線を消した画像を作る(明るさの最大値フィルタのあと最小値フィルタ。グレースケールのクロージング)。
    // 解答用紙のマーカーは、解答欄の枠線や下の欄に接して印刷されている。写真ではぼやけて枠線とつながり、
    // 四角形として見つけられないので、radius より細い線を消してから探し直す。マーカーの太い部分は残る。
    // image は { width, height, data(RGBA) }。同じ形の新しい画像を返す(元の画像は変えない)。
    function closeThinLines(image, radius) {
        const w = image.width, h = image.height, src = image.data, n = w * h;
        const r = Math.max(1, Math.round(radius));
        let a = new Uint8ClampedArray(n);
        for (let i = 0; i < n; i++) a[i] = (src[i * 4] + src[i * 4 + 1] + src[i * 4 + 2]) / 3;
        let b = new Uint8ClampedArray(n);
        const pass = (from, to, useMax, horizontal) => {
            const len = horizontal ? w : h, lines = horizontal ? h : w;
            const step = horizontal ? 1 : w, lineStep = horizontal ? w : 1;
            for (let line = 0; line < lines; line++) {
                const base = line * lineStep;
                for (let k = 0; k < len; k++) {
                    const lo = Math.max(0, k - r), hi = Math.min(len - 1, k + r);
                    let v = from[base + lo * step];
                    for (let j = lo + 1; j <= hi; j++) {
                        const s = from[base + j * step];
                        if (useMax ? s > v : s < v) v = s;
                    }
                    to[base + k * step] = v;
                }
            }
        };
        pass(a, b, true, true); pass(b, a, true, false);
        pass(a, b, false, true); pass(b, a, false, false);
        const data = new Uint8ClampedArray(n * 4);
        for (let i = 0; i < n; i++) { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = a[i]; data[i * 4 + 3] = 255; }
        return { width: w, height: h, data };
    }

    // 線を消すときの太さ(ミリ)。細い順に試し、4個そろったところでやめる。
    const THIN_LINE_MM = [0.4, 0.7, 1.0];

    // PDF のページを描く倍率。写真から作った PDF はページの大きさがまちまち(A4 の3倍、半分以下など)なので、
    // 短い辺が A4 を baseScale 倍で描いたときと同じ幅になるようにそろえる。A4 の PDF では今までと同じ倍率になる。
    function renderScaleFor(pageWidth, pageHeight, baseScale) {
        const shortSide = Math.min(Number(pageWidth) || 0, Number(pageHeight) || 0);
        if (!(shortSide > 0)) return baseScale;
        const scale = baseScale * 595.28 / shortSide;
        return Math.min(Math.max(scale, 0.2), 8);
    }

    const api = { resolveMarkerPoints, quarterTurns, rotatePoint, readDigitRow, decideEntryNumber, pickMarkerCenters, closeThinLines, renderScaleFor, THIN_LINE_MM, MIN_FILL_GAP, BLANK_GAP, MAX_SECOND_RATIO };
    root.CIQScanReading = api;
    if (typeof window !== 'undefined') window.CIQScanReading = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
