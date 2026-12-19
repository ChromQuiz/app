// share_card.js — SNS共有用の成績カード画像を、用意した画像(assets/share_card.jpg)に数字を書き込んで作る
//
// 画像は 1920×1080。「順位」「得点」「前半」の欄の位置に、数字だけを書き込む。
// 画像を差し替えるときは、同じ大きさ・同じ欄の配置にするか、下の座標を合わせて直す。
//
// 数字のフォントは、幅の狭い Barlow Condensed ExtraBold(SIL Open Font License。fonts/BarlowCondensed-OFL.txt)を
// サイトに同梱して使う(端末ごとに見た目が変わらないように)。読み込めなかったときは、端末のフォントで書く。

const ShareCard = (() => {
    const TEMPLATE_URL = 'assets/share_card.jpg?v=1';
    const FONT_URL = 'fonts/BarlowCondensed-ExtraBold-latin.woff2';
    const FONT_NAME = 'CIQ Card Numerals';
    const FONT_WEIGHT = 800;
    const FONT_STACK = `"${FONT_NAME}", "SF Pro Display", -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif`;
    const W = 1920, H = 1080;
    const INK = '#2b3a66';            // 画像の文字と同じ紺
    const SHADOW = 'rgba(0, 0, 0, 0.32)';

    // 順位の大きさは全員同じ。1位〜RANK_LIMIT位のうち、いちばん幅の広い順位(このフォントでは 142nd)が
    // 欄に入る大きさで固定する。数字の幅がそろっていないフォントなので、実際に測って決める。
    // 参加者が RANK_LIMIT 人をこえる大会では、ここを増やす(桁が増えると全員の数字が小さくなる)。
    const RANK_LIMIT = 199;
    const RANK = { x: 610, y: 860, maxWidth: 540, maxSize: 360 };
    const SUFFIX_SCALE = 0.5;         // 「st / nd / rd / th」は小さく右上に(画像のロゴ「13th」と同じ書き方)
    const SUFFIX_RAISE = 0.33;        // 数字の大きさに対する、序数の持ち上げ
    const SUFFIX_GAP = 0.03;
    // 得点・前半は、順位の数字の大きさに対する比で決める
    const SUB_SCALE = 0.55;
    const SCORE = { x: 1330, y: 665 };
    const FIRST_HALF = { x: 1290, y: 905 };

    let templatePromise = null;
    function loadTemplate() {
        if (!templatePromise) {
            templatePromise = new Promise((resolve, reject) => {
                const img = new Image();
                img.decoding = 'async';
                img.onload = () => resolve(img);
                img.onerror = () => { templatePromise = null; reject(new Error('共有カードの画像を読み込めませんでした。')); };
                img.src = TEMPLATE_URL;
            });
        }
        return templatePromise;
    }

    let fontPromise = null;
    function loadFont() {
        if (!fontPromise) {
            fontPromise = (async () => {
                if (typeof FontFace !== 'function' || !document.fonts) return;
                const face = new FontFace(FONT_NAME, `url(${FONT_URL})`, { weight: String(FONT_WEIGHT) });
                await face.load();
                document.fonts.add(face);
            })().catch(e => {
                // フォントがなくても、端末のフォントで書けばよい
                console.warn('共有カードのフォントを読み込めませんでした:', e);
            });
        }
        return fontPromise;
    }

    const fontAt = size => `${FONT_WEIGHT} ${size}px ${FONT_STACK}`;

    function ordinal(n) {
        const v = n % 100;
        if (v >= 11 && v <= 13) return `${n}th`;
        return n + ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
    }

    // 「102nd」→ ['102', 'nd']。数字だけ(得点など)は序数なし
    function splitOrdinal(value) {
        const m = String(value ?? '-').match(/^(\d+)(st|nd|rd|th)?$/);
        return m ? [m[1], m[2] || ''] : [String(value ?? '-'), ''];
    }

    function measure(ctx, num, suffix, size) {
        ctx.font = fontAt(size);
        const numWidth = ctx.measureText(num).width;
        let suffixWidth = 0;
        if (suffix) {
            ctx.font = fontAt(size * SUFFIX_SCALE);
            suffixWidth = ctx.measureText(suffix).width + size * SUFFIX_GAP;
        }
        return { numWidth, total: numWidth + suffixWidth };
    }

    function rankSize(ctx) {
        let widest = 0;
        for (let n = 1; n <= RANK_LIMIT; n += 1) {
            const [num, suffix] = splitOrdinal(ordinal(n));
            widest = Math.max(widest, measure(ctx, num, suffix, RANK.maxSize).total);
        }
        return widest > RANK.maxWidth ? Math.floor(RANK.maxSize * RANK.maxWidth / widest) : RANK.maxSize;
    }

    function drawValue(ctx, value, cx, baseline, size) {
        const [num, suffix] = splitOrdinal(value);
        const { numWidth, total } = measure(ctx, num, suffix, size);
        const left = cx - total / 2;
        ctx.save();
        ctx.fillStyle = INK;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.shadowColor = SHADOW;
        ctx.shadowBlur = Math.round(size * 0.04);
        ctx.shadowOffsetX = Math.round(size * 0.025);
        ctx.shadowOffsetY = Math.round(size * 0.025);
        ctx.font = fontAt(size);
        ctx.fillText(num, left, baseline);
        if (suffix) {
            ctx.font = fontAt(size * SUFFIX_SCALE);
            ctx.fillText(suffix, left + numWidth + size * SUFFIX_GAP, baseline - size * SUFFIX_RAISE);
        }
        ctx.restore();
    }

    // rank は序数つき(例: "5th")、score / firstHalfScore は数字
    async function generate({ rank, score, firstHalfScore }) {
        const [template] = await Promise.all([loadTemplate(), loadFont()]);

        const canvas = document.createElement('canvas');
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(template, 0, 0, W, H);

        const size = rankSize(ctx);
        const subSize = Math.round(size * SUB_SCALE);
        drawValue(ctx, rank, RANK.x, RANK.y, size);
        drawValue(ctx, score, SCORE.x, SCORE.y, subSize);
        drawValue(ctx, firstHalfScore, FIRST_HALF.x, FIRST_HALF.y, subSize);

        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
        // 大きな画像のメモリを早めに返す
        canvas.width = 0;
        canvas.height = 0;
        if (!blob) throw new Error('共有カードを作れませんでした。');
        return blob;
    }

    return { generate };
})();
