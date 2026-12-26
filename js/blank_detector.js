// blank_detector.js — 解答欄が空欄かどうかを、読み込んだ用紙の画素から判定する(DOM に依存しない)。
//
// 解答欄の内側だけを見る。枠線と、左上に印刷された問題番号は見ない。
// 紙の地色より濃い画素のうち、小さな点(ごみ)を除いた面積が、ごく小さいときだけ「空欄」とする。
// 迷うときは「空欄ではない」にする。通常の採点に回るだけで済むため。
// 空欄と判定した答案も、採点ボードの「空欄」で人が確認する。

const CIQBlankDetector = (() => {
    const VERSION = 'blank-v1';
    // 解答用紙(js/admin_prep.js の buildLayoutConfig)の寸法。解答欄の幅は (210 - 15*2) / 5 = 36mm。
    const CELL_WIDTH_MM = 36;
    const BORDER_INSET_MM = 1.3;        // 枠線と、位置のずれの分
    const NUMBER_WIDTH_MM = 7.5;        // 左上の問題番号(左端から2mm、8pt、最大3桁)
    const NUMBER_HEIGHT_MM = 5;
    const INK_CONTRAST = 30;            // 地色との明るさの差(0〜255)。薄い鉛筆も拾う
    const MIN_SPECK_MM2 = 0.2;          // これより小さい点は、ごみとして数えない
    // 濃い部分の合計が、これ以下なら空欄。実際のスキャン1700欄では、空欄は 0.42 以下、答えは 3.31 以上だった(2026-12-26)
    const MAX_BLANK_INK_MM2 = 0.5;
    const MIN_PAPER_BRIGHTNESS = 120;   // 地色がこれより暗いときは、判定しない

    // 1つの解答欄の、書き込みの面積(mm²)。判定できないときは null。
    function measureInk(image, region) {
        const pxPerMm = Number(region?.w || 0) / CELL_WIDTH_MM;
        if (!(pxPerMm > 0)) return null;
        const inset = BORDER_INSET_MM * pxPerMm;
        const left = Math.ceil(region.x + inset);
        const top = Math.ceil(region.y + inset);
        const right = Math.floor(region.x + region.w - inset);
        const bottom = Math.floor(region.y + region.h - inset);
        // 解答欄が用紙の外にはみ出しているときは、位置を信用できない
        if (left < 0 || top < 0 || right > image.width || bottom > image.height) return null;
        const width = right - left;
        const height = bottom - top;
        if (width < 10 || height < 10) return null;

        const numberRight = region.x + NUMBER_WIDTH_MM * pxPerMm;
        const numberBottom = region.y + NUMBER_HEIGHT_MM * pxPerMm;
        const isNumberArea = (x, y) => left + x < numberRight && top + y < numberBottom;

        const gray = new Uint8Array(width * height);
        const histogram = new Uint32Array(256);
        let counted = 0;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const from = ((top + y) * image.width + left + x) * 4;
                const value = Math.round(image.data[from] * 0.299 + image.data[from + 1] * 0.587 + image.data[from + 2] * 0.114);
                gray[y * width + x] = value;
                if (isNumberArea(x, y)) continue;
                histogram[value]++;
                counted++;
            }
        }
        // 地色 = 明るさの中央値(書き込みは、解答欄の半分を超えない)
        let paper = 255;
        for (let sum = 0, value = 0; value < 256; value++) {
            sum += histogram[value];
            if (sum * 2 >= counted) { paper = value; break; }
        }
        if (paper < MIN_PAPER_BRIGHTNESS) return null;

        const ink = new Uint8Array(width * height);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const index = y * width + x;
                if (gray[index] <= paper - INK_CONTRAST && !isNumberArea(x, y)) ink[index] = 1;
            }
        }

        // つながった画素をまとめて数え、小さな点を除く
        const minSpeck = MIN_SPECK_MM2 * pxPerMm * pxPerMm;
        const stack = [];
        let inkPixels = 0;
        for (let start = 0; start < ink.length; start++) {
            if (!ink[start]) continue;
            let size = 0;
            ink[start] = 0;
            stack.push(start);
            while (stack.length) {
                const index = stack.pop();
                size++;
                const cx = index % width;
                const cy = (index - cx) / width;
                for (let ny = Math.max(0, cy - 1); ny <= Math.min(height - 1, cy + 1); ny++) {
                    for (let nx = Math.max(0, cx - 1); nx <= Math.min(width - 1, cx + 1); nx++) {
                        const next = ny * width + nx;
                        if (!ink[next]) continue;
                        ink[next] = 0;
                        stack.push(next);
                    }
                }
            }
            if (size >= minSpeck) inkPixels += size;
        }
        return inkPixels / (pxPerMm * pxPerMm);
    }

    // 用紙1枚分。regions は { q1: {x, y, w, h}, … }。ink は基準の調整用(保存しない)。
    function detect(image, regions) {
        const questions = [];
        const ink = {};
        for (const [key, region] of Object.entries(regions || {})) {
            const area = region ? measureInk(image, region) : null;
            ink[key] = area;
            if (area !== null && area <= MAX_BLANK_INK_MM2) questions.push(key);
        }
        return { blankCells: { version: VERSION, questions }, ink };
    }

    return { VERSION, MAX_BLANK_INK_MM2, measureInk, detect };
})();

window.CIQBlankDetector = CIQBlankDetector;
