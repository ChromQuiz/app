// share_card.js — SNS共有用の成績カード画像を、用意した画像(assets/share_card.jpg)に数字を書き込んで作る
//
// 画像は 1920×1080。「順位」「得点」「前半」の欄の位置に、数字だけを書き込む。
// 画像を差し替えるときは、同じ大きさ・同じ欄の配置にするか、下の FIELDS の座標を合わせて直す。

const ShareCard = (() => {
    const TEMPLATE_URL = 'assets/share_card.jpg?v=1';
    const W = 1920, H = 1080;
    const FONT = '"SF Pro Display", -apple-system, BlinkMacSystemFont, "Helvetica Neue", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", sans-serif';
    const INK = '#2b3a66';            // 画像の文字と同じ紺
    const SHADOW = 'rgba(0, 0, 0, 0.32)';

    // 数字の中心(x)と下端(baseline)、文字の大きさ、はみ出さない最大幅
    const FIELDS = {
        rank: { x: 625, y: 850, size: 300, maxWidth: 560 },
        score: { x: 1330, y: 660, size: 165, maxWidth: 520 },
        firstHalf: { x: 1290, y: 905, size: 165, maxWidth: 520 },
    };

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

    function drawNumber(ctx, field, value) {
        const text = String(value ?? '-');
        let size = field.size;
        ctx.font = `800 ${size}px ${FONT}`;
        // 桁が多くても欄からはみ出さないよう、幅に合わせて小さくする
        const width = ctx.measureText(text).width;
        if (width > field.maxWidth) {
            size = Math.floor(size * field.maxWidth / width);
            ctx.font = `800 ${size}px ${FONT}`;
        }
        ctx.save();
        ctx.fillStyle = INK;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        ctx.shadowColor = SHADOW;
        ctx.shadowBlur = Math.round(size * 0.04);
        ctx.shadowOffsetX = Math.round(size * 0.025);
        ctx.shadowOffsetY = Math.round(size * 0.025);
        ctx.fillText(text, field.x, field.y);
        ctx.restore();
    }

    async function generate({ rank, score, firstHalfScore }) {
        const template = await loadTemplate();
        try { await document.fonts.ready; } catch (e) {}

        const canvas = document.createElement('canvas');
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(template, 0, 0, W, H);

        drawNumber(ctx, FIELDS.rank, rank);
        drawNumber(ctx, FIELDS.score, score);
        drawNumber(ctx, FIELDS.firstHalf, firstHalfScore);

        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
        // 大きな画像のメモリを早めに返す
        canvas.width = 0;
        canvas.height = 0;
        if (!blob) throw new Error('共有カードを作れませんでした。');
        return blob;
    }

    return { generate };
})();
