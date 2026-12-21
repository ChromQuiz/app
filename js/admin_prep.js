// admin_prep.js — 解答用紙生成 + 答案読み取り処理
        // ============================
        // TAB 1: 解答用紙
        // ============================
        const marker_b64 = [
            "data:image/png;base64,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",
            "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAfQAAAH0CAAAAADuvYBWAAAJk0lEQVR4Ae3BQQHAQAzDMJs/6IxE+tlFknmOzHNkniPzHJnnyDxH5jkyz5F5jsxzZJ4j8xyZ58g8R+Y5Ms+ReY7Mc2SeI/McmefIPEfmOTLPkXmOzHNkniPzHJnnyDxH5jkyz5F5jsxzZJ4j8xyZ58g8R+Y5Ms+ReY7Mc2SeI/McmefIPEfmOTLPkXmOzHNkniPzHJnnyDxH5jkyz5F5jsxzZJ4j8xyZ58g8R+Y5Ms+ReY7Mc2SeI/McmefIPEfmOTLPkZJQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRUy56QkVMick5JQIXNOSkKFzDkpCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RCSkKFdIQ/kgopCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RCSkKFdIQ/kgopCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RCSkKFdIQ/kgopCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RCSkKFdIQ/kgopCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RCSkKFdIQ/kgopCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RCSkKFdIQ/kgopCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RCSkKFdIQ/kgopCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RCSkKFdIQ/kgopCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RCSkKFdIQ/kgopCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RCSkKFdIQ/kgopCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RCSkKFdIQ/kgopCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RCSkKFdIQ/kgopCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RCSkKFdIQ/kgopCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RCSkKFdIQ/kgopCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RCSkKFdIQ/kgopCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RCSkKFdIQ/kgopCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RCSkKFdIQ/kgopCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RCSkKFdIQ/kgopCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RCSkKFdIQ/kgopCRXSEf5IKqQkVEhH+COpkJJQIR3hj6RC5jkyz5F5jsxzZJ4j8xyZ58g8R+Y5Ms+ReY7Mc2SeI/McmefIPEfmOTLPkXmOzHNkniPzHJnnyDxH5jkyz5F5jsxzZJ4j8xyZ58g8R+Y5Ms+ReY7Mc2SeI/McmefIPEfmOTLPkXmOzHNkniPzHJnnyDxH5jkyz5F5jsxzZJ4j8xyZ58g8R+Y5Ms+ReY7Mc2SeI/McmefIPEfmOTLPkXmOzHNkniPzHJnnfCsargSn6pZVAAAAAElFTkSuQmCC",
            "data:image/png;base64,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",
            "data:image/png;base64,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"
        ];

        pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

        const ANSWER_UPLOAD_DEBUG_VERSION = '2026-07-01-answer-upload-v6';
        const ANSWER_UPLOAD_DEBUG = localStorage.getItem('ciqUploadDebug') === '1';
        if (ANSWER_UPLOAD_DEBUG) console.info('[CIQ upload debug] admin_prep loaded', { version: ANSWER_UPLOAD_DEBUG_VERSION });
        const ANSWER_SCAN_RENDER_SCALE = 1.9;

        function summarizeNumbers(numbers) {
            const clean = (numbers || [])
                .map(number => Number(number))
                .filter(number => Number.isFinite(number))
                .sort((a, b) => a - b);
            return {
                count: clean.length,
                min: clean.length ? clean[0] : null,
                max: clean.length ? clean[clean.length - 1] : null,
                first: clean.slice(0, 10),
                last: clean.slice(-10),
            };
        }

        function logUploadDebug(label, details = {}) {
            if (!ANSWER_UPLOAD_DEBUG) return;
            console.info('[CIQ upload debug]', label, details);
        }

        function createPerfStats() {
            return {
                startedAt: performance.now(),
                pdfLoadMs: 0,
                pageRenderMs: 0,
                pageDetectMs: 0,
                imageEncodeMs: 0,
                uploadMs: 0,
                pages: 0,
                bytes: 0,
            };
        }

        function addMs(stats, key, startedAt) {
            stats[key] += performance.now() - startedAt;
        }

        function roundedMs(value) {
            return Math.round(value);
        }

        function logPerf(label, stats, extra = {}) {
            console.info('[CIQ perf]', label, {
                ...extra,
                pages: stats.pages,
                imageBytes: stats.bytes,
                totalMs: roundedMs(performance.now() - stats.startedAt),
                pdfLoadMs: roundedMs(stats.pdfLoadMs),
                pageRenderMs: roundedMs(stats.pageRenderMs),
                pageDetectMs: roundedMs(stats.pageDetectMs),
                imageEncodeMs: roundedMs(stats.imageEncodeMs),
                uploadMs: roundedMs(stats.uploadMs),
            });
        }

        function setProgressClass(el, percent) {
            if (!el) return;
            const rounded = Math.max(0, Math.min(100, Math.round(percent / 5) * 5));
            Array.from(el.classList).forEach(cls => {
                if (cls.startsWith('progress-p-')) el.classList.remove(cls);
            });
            el.classList.add(`progress-p-${rounded}`);
        }

        async function buildLayoutConfig(qCount) {
            const qCols = 5;
            const pageWidth = 210, pageHeight = 297;
            const config = { questionCount: qCount, columns: qCols, questionOrder: 'horizontal', scale: ANSWER_SCAN_RENDER_SCALE, tombo: [], markCells: [], answerRegions: [] };
            const markerSize = 10, margin = 5;
            const markerPositions = [{ x: margin, y: margin, id: 0 }, { x: pageWidth - margin - markerSize, y: margin, id: 1 }, { x: margin, y: pageHeight - margin - markerSize, id: 2 }, { x: pageWidth - margin - markerSize, y: pageHeight - margin - markerSize, id: 3 }];
            
            for (const p of markerPositions) config.tombo.push({ x: p.x, y: p.y, w: markerSize, h: markerSize });
            
            const gridMarginX = 15, gridMarginTop = 5, gridSpaceWidth = pageWidth - gridMarginX * 2;
            const colWidth = gridSpaceWidth / qCols, rows = Math.ceil(qCount / qCols), maxGridHeight = 260, rowHeight = maxGridHeight / rows;
            
            for (let i = 0; i < qCount; i++) {
                const row = Math.floor(i / qCols), col = i % qCols;
                const x = gridMarginX + col * colWidth, y = gridMarginTop + row * rowHeight;
                config.answerRegions.push({ x, y, w: colWidth, h: rowHeight });
            }
            
            const markerBottom = pageHeight - margin; // 292mm
            const boxX = 15, boxY = gridMarginTop + maxGridHeight + 2, boxW = 180, boxH = markerBottom - boxY, rH = boxH / 3;
            const L2 = boxX + 13, bubbleW = 3.2, bubbleH = 5.0;
            
            for (let row = 0; row < 3; row++) {
                const cy = boxY + row * rH + rH / 2;
                for (let col = 0; col < 10; col++) {
                    const cx = L2 + 1.5 + col * 4.2;
                    config.markCells.push({ x: cx, y: cy - bubbleH / 2, w: bubbleW, h: bubbleH, row, col });
                }
            }
            return config;
        }

        // 保存できたら true。問題数が不正、確認で取りやめ、保存の失敗のときは false(呼び出し側は処理を止める)。
        async function saveQuestionCount() {
            const qCount = parseInt(document.getElementById('question-count').value);
            if (!qCount || qCount < 10 || qCount % 10 !== 0) { showAdminToast("問題数は10の倍数で指定してください"); return false; }
            if (!(await confirmQuestionCountChange(qCount))) {
                document.getElementById('question-count').value = totalQuestions;
                return false;
            }
            try {
                await CIQSupabaseAPI.updateProject(projectId, { question_count: qCount });
                totalQuestions = qCount;
                showAdminToast("問題数とレイアウトを保存しました。", "success");
                return true;
            } catch (err) {
                showAdminToast('問題数を保存できませんでした。（詳細：' + errorDetail(err) + '）');
                return false;
            }
        }

        async function generatePDF() {
            try {
                const qCount = parseInt(document.getElementById('question-count').value);
                const qCols = 5;
                if (qCount < 10 || qCount % 10 !== 0) { showAdminToast("問題数は10の倍数で指定してください"); return; }
                // 自動的に問題数も保存(保存できなかったときはPDFを作らない)
                if (!(await saveQuestionCount())) return;
                window.jsPDF = window.jspdf.jsPDF;
                const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
                const pageWidth = 210, pageHeight = 297;
                const config = { questionCount: qCount, columns: qCols, questionOrder: 'horizontal', scale: ANSWER_SCAN_RENDER_SCALE, tombo: [], markCells: [], answerRegions: [] };
                const markerSize = 10, margin = 5;
                // マーカー画像をcanvas経由でjsPDFに渡す（PNGデコーダ不具合 & JPEG劣化回避）
                const markerPositions = [{ x: margin, y: margin, id: 0 }, { x: pageWidth - margin - markerSize, y: margin, id: 1 }, { x: margin, y: pageHeight - margin - markerSize, id: 2 }, { x: pageWidth - margin - markerSize, y: pageHeight - margin - markerSize, id: 3 }];
                for (const p of markerPositions) {
                    const img = await new Promise((resolve, reject) => {
                        const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = `aruco_markers/marker_id${p.id}.png`;
                    });
                    const mc = document.createElement('canvas'); mc.width = img.width; mc.height = img.height;
                    const mctx = mc.getContext('2d');
                    mctx.fillStyle = '#ffffff'; mctx.fillRect(0, 0, mc.width, mc.height);
                    mctx.drawImage(img, 0, 0);
                    doc.addImage(mc, 'PNG', p.x, p.y, markerSize, markerSize);
                }
                const fontRes = await fetch("fonts/BIZUDGothic-Subset.ttf");
                const fontBuffer = await fontRes.arrayBuffer();
                let binary = ''; const bytes = new Uint8Array(fontBuffer);
                for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
                doc.addFileToVFS('BIZUDGothic.ttf', window.btoa(binary));
                doc.addFont('BIZUDGothic.ttf', 'BIZUDGothic', 'normal');
                doc.setFont('BIZUDGothic'); doc.setFontSize(8); doc.setTextColor(50);
                const gridMarginX = 15, gridMarginTop = 5, gridSpaceWidth = pageWidth - gridMarginX * 2;
                const colWidth = gridSpaceWidth / qCols, rows = Math.ceil(qCount / qCols), maxGridHeight = 260, rowHeight = maxGridHeight / rows;
                doc.setLineWidth(0.2);
                for (let i = 0; i < qCount; i++) {
                    const row = Math.floor(i / qCols), col = i % qCols;
                    const x = gridMarginX + col * colWidth, y = gridMarginTop + row * rowHeight;
                    doc.rect(x, y, colWidth, rowHeight, 'S'); doc.text((i + 1).toString(), x + 2, y + 4);
                }
                function drawVerticalText(doc, str, x, centerY) {
                    const chars = str.split(''), spacing = 3.5, startY = centerY - ((chars.length - 1) * spacing) / 2;
                    chars.forEach((c, i) => doc.text(c, x, startY + i * spacing, { align: 'center', baseline: 'middle' }));
                }
                const markerBottom = pageHeight - margin; // 292mm
                const isFullOpen = false;
                const gradeLabel = isFullOpen ? "都道府県" : "学年";

                const boxX = 15, boxY = gridMarginTop + maxGridHeight + 2, boxW = 180, boxH = markerBottom - boxY;
                doc.rect(boxX, boxY, boxW, boxH, 'S');
                const L1 = boxX + 6, L2 = boxX + 13, L3 = boxX + 57, L4 = L3 + 6, L5 = L4 + 18, L6 = L5 + 6, L7 = L6 + 40, L8 = L7 + 6;
                [L1, L2, L3, L4, L5, L6, L7, L8].forEach(lx => doc.line(lx, boxY, lx, boxY + boxH, 'S'));
                const rH = boxH / 3;
                doc.line(L1, boxY + rH, L3, boxY + rH, 'S'); doc.line(L1, boxY + rH * 2, L3, boxY + rH * 2, 'S');
                doc.setFontSize(8);
                drawVerticalText(doc, "受付番号", boxX + 3, boxY + boxH / 2);
                drawVerticalText(doc, gradeLabel, L3 + 3, boxY + boxH / 2);
                drawVerticalText(doc, "所属", L5 + 3, boxY + boxH / 2);
                drawVerticalText(doc, "氏名", L7 + 3, boxY + boxH / 2);
                const bubbleW = 3.2, bubbleH = 5.0;
                for (let row = 0; row < 3; row++) {
                    const cy = boxY + row * rH + rH / 2;
                    for (let col = 0; col < 10; col++) {
                        const cx = L2 + 1.5 + col * 4.2;
                        doc.ellipse(cx + bubbleW / 2, cy, bubbleW / 2, bubbleH / 2, 'S');
                        doc.text(col.toString(), cx + bubbleW / 2, cy, { align: 'center', baseline: 'middle' });
                    }
                }
                const sheetType = isFullOpen ? 'fullopen_' : '';
                doc.save(`answer_sheet_${sheetType}${qCount}q.pdf`);
                showAdminToast("PDFをダウンロードしました。", "success");
            } catch (err) {
                showAdminToast('解答用紙のPDFを作成できませんでした。（詳細：' + errorDetail(err) + '）');
            }
        }

        // ============================
        // TAB 2: 答案読込・管理
        // ============================
        const workCanvas = document.getElementById('work-canvas');
        const workCtx = workCanvas.getContext('2d');
        let scanConfig = null, scanAnswers = [];
        const ANSWER_PAGE_IMAGE_MAX_WIDTH = 840;
        const ANSWER_PAGE_IMAGE_QUALITY = 0.18;
        // 用紙は、サーバーが読める JPEG で保存する（WebP はサーバー側で読めない）
        const ANSWER_PAGE_JPEG_QUALITY = 0.45;
        // 取り込み中に、先頭の何問ぶんの解答欄画像を作っておくか（採点は1問目から始まるため）
        const EARLY_CELL_QUESTIONS = 10;
        const EARLY_CELL_QUALITY = 0.64;

        function canvasToBlob(canvas, type = 'image/webp', quality = ANSWER_PAGE_IMAGE_QUALITY) {
            const encode = (mime, q) => new Promise((resolve, reject) => {
                canvas.toBlob((blob) => {
                    if (blob) resolve(blob);
                    else reject(new Error('画像を圧縮できませんでした。'));
                }, mime, q);
            });
            // Safari は WebP を書き出せず PNG になる。PNG は数倍重いので JPEG で書き直す
            return encode(type, quality).then((blob) => (
                blob.type === type || type !== 'image/webp'
                    ? blob
                    : encode('image/jpeg', Math.min(0.9, quality + 0.25))
            ));
        }

        // 保存する用紙画像（sourceCanvas）から、先頭の数問ぶんの解答欄画像を切り出す。
        // 座標は取り込み時の用紙幅(sourceWidth)基準なので、保存画像の幅との比で換算する（採点画面の切り出しと同じ式）。
        async function cropEarlyCells(sourceCanvas, cellRegions, sourceWidth, questionCount) {
            const cells = [];
            const scale = sourceWidth ? sourceCanvas.width / sourceWidth : 1;
            const count = Math.min(EARLY_CELL_QUESTIONS, questionCount);
            for (let q = 1; q <= count; q++) {
                const region = cellRegions[`q${q}`];
                if (!region) continue;
                try {
                    const x = Math.max(0, Math.round(region.x * scale));
                    const y = Math.max(0, Math.round(region.y * scale));
                    const w = Math.max(1, Math.round(region.w * scale));
                    const h = Math.max(1, Math.round(region.h * scale));
                    const cell = document.createElement('canvas');
                    cell.width = Math.min(w, Math.max(1, sourceCanvas.width - x));
                    cell.height = Math.min(h, Math.max(1, sourceCanvas.height - y));
                    cell.getContext('2d').drawImage(sourceCanvas, x, y, cell.width, cell.height, 0, 0, cell.width, cell.height);
                    const blob = await canvasToBlob(cell, 'image/webp', EARLY_CELL_QUALITY);
                    cell.width = 0;
                    cell.height = 0;
                    cells.push({ questionNumber: q, blob });
                } catch (_) {
                    // 作れなかった問題は、あとから裏で作る
                }
            }
            return cells;
        }

        function clearPdfFileSelection(fileInput) {
            if (fileInput) fileInput.value = '';
            const fileName = document.getElementById('pdf-file-name');
            if (fileName) {
                fileName.textContent = '';
                fileName.classList.remove('has-file');
            }
        }

        function releaseScanAnswerCanvases() {
            scanAnswers.forEach(answer => {
                if (!answer.fullCanvas) return;
                answer.fullCanvas.width = 0;
                answer.fullCanvas.height = 0;
                answer.fullCanvas = null;
            });
        }

        async function waitForUploadSlot(inFlight, limit) {
            while (inFlight.length >= limit) {
                await Promise.race(inFlight);
            }
        }

        async function rollbackUploadedAnswers(uploadedEntryNumbers) {
            if (!uploadedEntryNumbers.size) return;
            await Promise.allSettled(Array.from(uploadedEntryNumbers).map(entryNumber =>
                CIQSupabaseAPI.deleteAnswerPage(projectId, entryNumber)
            ));
        }

        async function loadAnswers() {
            const fileInput = document.getElementById('pdf-file');
            const file = fileInput.files[0];
            if (!file) return;

            logUploadDebug('loadAnswers:start', {
                projectId,
                fileName: file.name,
                fileSize: file.size,
                fileType: file.type,
            });

            const pdfValidation = await CIQUploadValidation.validatePdfFile(file);
            if (!pdfValidation.ok) {
                logUploadDebug('loadAnswers:pdfValidationFailed', {
                    message: pdfValidation.message,
                    fileSize: file.size,
                    fileType: file.type,
                });
                showAdminToast(pdfValidation.message, 'error');
                clearPdfFileSelection(fileInput);
                return;
            }

            scanConfig = await buildLayoutConfig(totalQuestions);
            if (!scanConfig) { showAdminToast('座標設定が見つかりません。先に解答用紙を発行してください。'); return; }
            // レイアウト座標が未生成の場合は自動生成して保存
            if (!scanConfig.tombo || !scanConfig.markCells || !scanConfig.answerRegions) {
                const qCount = scanConfig.questionCount || totalQuestions;
                scanConfig = await buildLayoutConfig(qCount);
            }

            const overlay = document.getElementById('save-overlay');
            const overlayBar = document.getElementById('save-overlay-bar');
            const overlayText = document.getElementById('save-overlay-text');
            const overlayTitle = overlay.querySelector('h2');
            overlay.classList.add('is-visible-flex');
            setProgressClass(overlayBar, 0);
            overlayTitle.textContent = '答案を読み込み中…';
            let uploadedEntryNumbers = new Set();
            let uploadedPagePaths = new Set();
            let inFlightUploads = [];
            let pdfDoc = null;
            // 読み込み・保存の最中に画面を閉じると、まだ保存していないページが失われる。閉じようとしたら、ブラウザが確認する。
            const leaveGuard = (event) => { event.preventDefault(); event.returnValue = ''; };
            window.addEventListener('beforeunload', leaveGuard);

            try {
                const perfStats = createPerfStats();
                let stepStartedAt = performance.now();
                const arrayBuffer = await file.arrayBuffer();
                pdfDoc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
                addMs(perfStats, 'pdfLoadMs', stepStartedAt);
                const total = pdfDoc.numPages; scanAnswers = [];
                logUploadDebug('loadAnswers:pdfLoaded', { totalPages: total });
                const pageValidation = CIQUploadValidation.validatePdfPageCount(total);
                if (!pageValidation.ok) throw new Error(pageValidation.message);

                overlayText.textContent = '参加者一覧と受付番号を確認中';
                const entries = await CIQSupabaseAPI.listEntriesForAdmin(projectId);
                const entryByNumber = new Map(entries.map(entry => [Number(entry.entry_number), entry]));
                entryNumbers = entries.map(entry => Number(entry.entry_number)).sort((a, b) => a - b);
                if (!entryNumbers.length) throw new Error('参加者一覧が空です。エントリーがそろってから答案を読み込んでください。');
                logUploadDebug('loadAnswers:entriesLoaded', {
                    projectId,
                    entries: summarizeNumbers(entryNumbers),
                });
                window._entriesRaw = Object.fromEntries(entries.map(entry => [entry.id, normalizeSupabaseEntry(entry)]));
                window.setAdminEntriesCount?.(entries.length);

                const seenEntryNumbers = new Map();   // 受付番号 → 最初に見つかったページ
                const skippedPages = [];              // 読み取れず、飛ばしたページ(残りは保存する)
                const uploadFailures = [];
                const answerPageRecords = [];
                const UPLOAD_CONCURRENCY = 8;
                let uploadedCount = 0;
                let lastUploadProgressText = '';

                logUploadDebug('loadAnswers:uploadPipelineStart', { totalPages: total, concurrency: UPLOAD_CONCURRENCY });

                function updateUploadProgress() {
                    const text = `${uploadedCount} / ${total} 件保存`;
                    if (text === lastUploadProgressText) return;
                    lastUploadProgressText = text;
                    setProgressClass(overlayBar, (uploadedCount / total) * 100);
                    overlayText.textContent = text;
                }

                async function enqueueUpload(answer) {
                    await waitForUploadSlot(inFlightUploads, UPLOAD_CONCURRENCY);
                    const promise = (async () => {
                        try {
                            const knownEntry = entryByNumber.get(Number(answer.entryNumber));
                            logUploadDebug('uploadEntry:pageStart', {
                                page: answer.page,
                                entryNumber: answer.entryNumber,
                                hasKnownEntry: Boolean(knownEntry?.id),
                            });
                            const uploadStartedAt = performance.now();
                            const storagePath = await CIQSupabaseAPI.uploadAnswerPageImage(projectId, answer.entryNumber, answer.pageImage);
                            addMs(perfStats, 'uploadMs', uploadStartedAt);
                            uploadedEntryNumbers.add(answer.entryNumber);
                            uploadedPagePaths.add(storagePath);
                            const earlyQuestions = {};
                            for (const early of answer.earlyCells || []) {
                                try {
                                    await CIQSupabaseAPI.uploadAnswerCellBlob(projectId, answer.entryNumber, early.questionNumber, early.blob, false);
                                    earlyQuestions[`q${early.questionNumber}`] = 'ready';
                                } catch (_) {
                                    // 保存できなかった問題は、あとから裏で作る
                                }
                            }
                            answerPageRecords.push({
                                entryId: knownEntry.id,
                                entryNumber: answer.entryNumber,
                                storagePath,
                                cells: answer.cellRegions,
                                pageWidth: answer.pageWidth,
                                cellGeneration: Object.keys(earlyQuestions).length
                                    ? CIQSupabaseAPI.buildCellGenerationPatch(earlyQuestions, 0)
                                    : null,
                            });
                        } catch (e) {
                            console.error(`Entry ${answer.entryNumber} upload error:`, e);
                            logUploadDebug('uploadEntry:pageFailed', {
                                page: answer.page,
                                entryNumber: answer.entryNumber,
                                code: e.code || null,
                                message: errorDetail(e),
                            });
                            uploadFailures.push({
                                entryNumber: answer.entryNumber,
                                page: answer.page,
                                message: errorDetail(e),
                            });
                        } finally {
                            answer.pageImage = null;
                            answer.earlyCells = null;
                            uploadedCount++;
                            updateUploadProgress();
                        }
                    })();
                    inFlightUploads.push(promise);
                    promise.finally(() => {
                        const index = inFlightUploads.indexOf(promise);
                        if (index >= 0) inFlightUploads.splice(index, 1);
                    });
                }

                for (let i = 1; i <= total; i++) {
                    overlayText.textContent = `${i} / ${total} ページ読込・保存中`;
                    setProgressClass(overlayBar, (i / total) * 100);

                    const page = await pdfDoc.getPage(i);
                    const pageSize = page.getViewport({ scale: 1 });
                    const viewport = page.getViewport({ scale: CIQScanReading.renderScaleFor(pageSize.width, pageSize.height, scanConfig.scale || 1.8) });
                    workCanvas.width = viewport.width; workCanvas.height = viewport.height;
                    workCtx.fillStyle = '#ffffff'; workCtx.fillRect(0, 0, workCanvas.width, workCanvas.height);
                    stepStartedAt = performance.now();
                    await page.render({ canvasContext: workCtx, viewport }).promise;
                    addMs(perfStats, 'pageRenderMs', stepStartedAt);

                    stepStartedAt = performance.now();
                    let detectedResult = detectTombo(scanConfig.tombo);
                    if (!detectedResult.error && detectedResult.markerMap[0] && detectedResult.markerMap[2]) {
                        if (detectedResult.markerMap[0].y > detectedResult.markerMap[2].y) {
                            const tc = document.createElement('canvas'); tc.width = workCanvas.width; tc.height = workCanvas.height;
                            const tctx = tc.getContext('2d'); tctx.translate(tc.width, tc.height); tctx.rotate(Math.PI); tctx.drawImage(workCanvas, 0, 0);
                            workCtx.clearRect(0, 0, workCanvas.width, workCanvas.height); workCtx.drawImage(tc, 0, 0);
                            detectedResult = detectTombo(scanConfig.tombo);
                        }
                    }
                    if (detectedResult.error) {
                        const origData = workCtx.getImageData(0, 0, workCanvas.width, workCanvas.height);
                        for (const angle of [Math.PI, Math.PI / 2, -Math.PI / 2]) {
                            const tc = document.createElement('canvas'); const isR = Math.abs(angle) === Math.PI / 2;
                            tc.width = isR ? workCanvas.height : workCanvas.width; tc.height = isR ? workCanvas.width : workCanvas.height;
                            const tctx = tc.getContext('2d'); tctx.translate(tc.width / 2, tc.height / 2); tctx.rotate(angle);
                            tctx.drawImage(workCanvas, -workCanvas.width / 2, -workCanvas.height / 2);
                            workCanvas.width = tc.width; workCanvas.height = tc.height; workCtx.drawImage(tc, 0, 0);
                            const rr = detectTombo(scanConfig.tombo);
                            if (!rr.error || rr.foundCount > detectedResult.foundCount) detectedResult = rr;
                            if (!detectedResult.error) break;
                            workCanvas.width = origData.width; workCanvas.height = origData.height; workCtx.putImageData(origData, 0, 0);
                        }
                    }
                    addMs(perfStats, 'pageDetectMs', stepStartedAt);


                    // 1ページの不備で全ページをやり直しにしない。飛ばして残りを保存し、最後に一覧で知らせる。
                    const skipPage = (reason) => {
                        skippedPages.push({ page: i, reason });
                        page.cleanup?.();
                    };
                    // 四隅のマーカーは3個以上要る(3個なら残りを補う)。2個以下では位置が決まらないので、推測で読まない。
                    const markerPoints = CIQScanReading.resolveMarkerPoints(detectedResult.markerMap);
                    if (!markerPoints.ok) {
                        skipPage(`四隅のマーカーを読み取れませんでした(見つかったのは${markerPoints.foundCount}個)`);
                        continue;
                    }
                    const transform = calcPerspectiveTransform(scanConfig.tombo.map(r => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })), markerPoints.points);
                    if (!transform) {
                        skipPage('四隅のマーカーの位置から、用紙の向きを決められませんでした');
                        continue;
                    }
                    const entryReading = readEntryNumber(scanConfig.markCells, transform);
                    if (!entryReading.ok) {
                        skipPage(entryReading.reason);
                        continue;
                    }
                    const entryNumber = entryReading.number;
                    if (!entryByNumber.has(Number(entryNumber))) {
                        skipPage(`受付番号 ${padNum(entryNumber)} の参加者が見つかりません`);
                        continue;
                    }
                    if (seenEntryNumbers.has(entryNumber)) {
                        // どちらが正しいか分からないので、あとのページを飛ばし、最初のページは保存したまま知らせる。
                        skipPage(`受付番号 ${padNum(entryNumber)} が p${seenEntryNumbers.get(entryNumber)} と重複しています(p${seenEntryNumbers.get(entryNumber)} は保存済み。どちらが正しいか確認してください)`);
                        continue;
                    }
                    // 受付の前でも、答案は取り込んで採点する(順位・出力に入るのは、受付を済ませた人だけ)。
                    // キャンセル済み・キャンセル待ちの人は採点の対象外なので、取り込まない(サーバーの採点の条件と同じ)。
                    const pageEntry = entryByNumber.get(Number(entryNumber));
                    if (pageEntry.checked_in !== true && !['registered', 'late'].includes(pageEntry.status)) {
                        skipPage(`受付番号 ${padNum(entryNumber)} はキャンセル済み、またはキャンセル待ちのため、取り込みませんでした`);
                        continue;
                    }
                    seenEntryNumbers.set(entryNumber, i);
                    // セルのクロップ座標を計算（画像は保存しない — 採点画面でオンデマンドクロップ）
                    const cellRegions = {};
                    for (let q = 0; q < (scanConfig.questionCount || 100); q++) {
                        const cr = transformRegion(scanConfig.answerRegions[q], transform);
                        cellRegions[`q${q + 1}`] = { x: Math.round(cr.x), y: Math.round(cr.y), w: Math.round(cr.w), h: Math.round(cr.h) };
                    }
                    // 採点画面ではページ全体を取得してセルを切り出すため、保存時点で転送量を抑える。
                    let pageBlob;
                    let earlyCells = [];
                    stepStartedAt = performance.now();
                    if (workCanvas.width > ANSWER_PAGE_IMAGE_MAX_WIDTH) {
                        const ratio = ANSWER_PAGE_IMAGE_MAX_WIDTH / workCanvas.width;
                        const sc = document.createElement('canvas');
                        sc.width = ANSWER_PAGE_IMAGE_MAX_WIDTH; sc.height = Math.round(workCanvas.height * ratio);
                        sc.getContext('2d').drawImage(workCanvas, 0, 0, sc.width, sc.height);
                        pageBlob = await canvasToBlob(sc, 'image/jpeg', ANSWER_PAGE_JPEG_QUALITY);
                        earlyCells = await cropEarlyCells(sc, cellRegions, workCanvas.width, scanConfig.questionCount || 100);
                        sc.width = 0;
                        sc.height = 0;
                    } else {
                        pageBlob = await canvasToBlob(workCanvas, 'image/jpeg', ANSWER_PAGE_JPEG_QUALITY);
                        earlyCells = await cropEarlyCells(workCanvas, cellRegions, workCanvas.width, scanConfig.questionCount || 100);
                    }
                    addMs(perfStats, 'imageEncodeMs', stepStartedAt);
                    perfStats.pages++;
                    perfStats.bytes += pageBlob?.size || 0;
                    const answer = { page: i, entryNumber, cellRegions, tomboError: detectedResult.error, pageImage: pageBlob, pageWidth: workCanvas.width, earlyCells };
                    scanAnswers.push({ page: i, entryNumber, tomboError: detectedResult.error });
                    await enqueueUpload(answer);
                    page.cleanup?.();
                }

                logUploadDebug('loadAnswers:scanComplete', {
                    scannedPages: scanAnswers.length,
                    detectedEntryNumbers: summarizeNumbers(scanAnswers.map(answer => answer.entryNumber)),
                    tomboErrorPages: scanAnswers.filter(answer => answer.tomboError).map(answer => answer.page),
                });

                if (!scanAnswers.length) {
                    const detail = skippedPages.slice(0, 3).map(item => `p${item.page}: ${item.reason}`).join(' / ');
                    throw new Error(`保存できるページがありませんでした${detail ? `（${detail}）` : ''}`);
                }

                overlayTitle.textContent = 'サーバーへ保存中…';
                overlayText.textContent = '保存できたか確認中';
                const entryNumberValidation = CIQUploadValidation.validateDetectedEntryNumbers(
                    scanAnswers.map(answer => answer.entryNumber),
                    entryNumbers
                );
                if (!entryNumberValidation.ok) {
                    logUploadDebug('loadAnswers:entryNumberValidationFailed', {
                        message: entryNumberValidation.message,
                        detectedEntryNumbers: summarizeNumbers(scanAnswers.map(answer => answer.entryNumber)),
                        knownEntryNumbers: summarizeNumbers(entryNumbers),
                    });
                    throw new Error(entryNumberValidation.message);
                }
                logUploadDebug('loadAnswers:entryNumberValidationPassed', {
                    detectedEntryNumbers: summarizeNumbers(scanAnswers.map(answer => answer.entryNumber)),
                });

                await Promise.allSettled(inFlightUploads);

                if (answerPageRecords.length) {
                    overlayText.textContent = '保存情報を更新中';
                    const metadataStartedAt = performance.now();
                    await CIQSupabaseAPI.upsertAnswerPages(projectId, answerPageRecords);
                    addMs(perfStats, 'uploadMs', metadataStartedAt);
                    // 保存が終わったので、ここから先は、画面を閉じてよい。解答欄の画像は、サーバーが作る。
                    // 進み具合は、画面に出る。サーバーを呼べなかったときだけ、知らせる(定期実行が、続きを進める)。
                    CIQSupabaseAPI.requestServerCellGeneration(projectId).then((generated) => {
                        if (!generated.ok && !generated.denied) {
                            showAdminToast('解答欄の画像を、すぐには作れませんでした。サーバーが、少しずつ、続きを作ります。', 'warning', 8000);
                        }
                    });
                    window.watchAnswerCellProgress?.();
                }

                overlayText.textContent = '完了しました。';
                logPerf('answerUploadComplete', perfStats, { uploadFailures: uploadFailures.length });
                setTimeout(() => { overlay.classList.remove('is-visible-flex'); }, 1000);
                const skippedDetail = skippedPages.slice(0, 3).map(item => `p${item.page}: ${item.reason}`).join(' / ')
                    + (skippedPages.length > 3 ? ` ほか${skippedPages.length - 3}ページ` : '');
                if (uploadFailures.length) {
                    const detail = uploadFailures
                        .slice(0, 3)
                        .map(f => `p${f.page}: ${f.message}`)
                        .join(' / ');
                    showAdminToast(`${uploadFailures.length}件を保存できませんでした。（詳細：${detail}）`, 'error');
                } else if (skippedPages.length) {
                    const saved = scanAnswers.length - uploadFailures.length;
                    showAdminToast(`${saved}件の答案を保存しました。${skippedPages.length}ページは飛ばしました（${skippedDetail}）。そのページだけ撮り直して、もう一度読み込んでください。`, 'warning', 12000);
                } else {
                    showAdminToast(`${scanAnswers.length}件の答案を保存しました。`, 'success');
                }
                loadEntryList();
            } catch (e) {
                await Promise.allSettled(inFlightUploads);
                await rollbackUploadedAnswers(uploadedEntryNumbers);
                await CIQSupabaseAPI.deleteAnswerPageStoragePaths(Array.from(uploadedPagePaths)).catch(() => {});
                console.error(e); overlay.classList.remove('is-visible-flex');
                showAdminToast('処理できませんでした。（詳細：' + errorDetail(e) + '）');
            } finally {
                window.removeEventListener('beforeunload', leaveGuard);
                releaseScanAnswerCanvases();
                workCanvas.width = 0;
                workCanvas.height = 0;
                await pdfDoc?.destroy?.();
                clearPdfFileSelection(fileInput);
            }
        }

        // 四隅のマーカーを探す。まず画像のまま探し、4個そろわなければ、細い線(解答欄の枠線)を消した画像で探し直す。
        function detectTombo(refTombo) {
            if (typeof AR === 'undefined') return { points: refTombo.map(r => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })), error: true, foundCount: 0, markerMap: {} };
            const imageData = workCtx.getImageData(0, 0, workCanvas.width, workCanvas.height);
            const markerMap = CIQScanReading.pickMarkerCenters(new AR.Detector().detect(imageData));
            const pxPerMm = Math.min(workCanvas.width, workCanvas.height) / 210;
            for (const mm of CIQScanReading.THIN_LINE_MM) {
                if (Object.keys(markerMap).length === 4) break;
                const cleaned = CIQScanReading.closeThinLines(imageData, pxPerMm * mm / 2);
                CIQScanReading.pickMarkerCenters(new AR.Detector().detect(cleaned), markerMap);
            }
            const detected = [0, 1, 2, 3].map((id, i) => {
                if (markerMap[id]) return markerMap[id];
                const ref = refTombo[i] || refTombo[0];
                return { x: ref.x + ref.w / 2, y: ref.y + ref.h / 2 };
            });
            const foundCount = Object.keys(markerMap).length;
            return { points: detected, error: foundCount < 4, foundCount, markerMap };
        }
        function calcPerspectiveTransform(src, dst) {
            if (src.length < 4 || dst.length < 4) return null;
            const A = [], b = [];
            for (let i = 0; i < 4; i++) {
                const sx = src[i].x, sy = src[i].y, dx = dst[i].x, dy = dst[i].y;
                A.push([sx, sy, 1, 0, 0, 0, -sx * dx, -sy * dx]); b.push(dx);
                A.push([0, 0, 0, sx, sy, 1, -sx * dy, -sy * dy]); b.push(dy);
            }
            const n = 8, M = A.map((row, i) => [...row, b[i]]);
            for (let col = 0; col < n; col++) { let mr = col; for (let r = col + 1; r < n; r++)if (Math.abs(M[r][col]) > Math.abs(M[mr][col])) mr = r;[M[col], M[mr]] = [M[mr], M[col]]; if (M[col][col] === 0) return null; for (let r = col + 1; r < n; r++) { const f = M[r][col] / M[col][col]; for (let j = col; j <= n; j++)M[r][j] -= f * M[col][j]; } }
            const h = new Array(n).fill(0); for (let i = n - 1; i >= 0; i--) { h[i] = M[i][n] / M[i][i]; for (let j = i - 1; j >= 0; j--)M[j][n] -= M[j][i] * h[i]; }
            return { h00: h[0], h01: h[1], h02: h[2], h10: h[3], h11: h[4], h12: h[5], h20: h[6], h21: h[7] };
        }
        function transformPoint(x, y, t) { if (!t) return { x, y }; const d = t.h20 * x + t.h21 * y + 1; return { x: (t.h00 * x + t.h01 * y + t.h02) / d, y: (t.h10 * x + t.h11 * y + t.h12) / d }; }
        function transformRegion(r, t) { const tl = transformPoint(r.x, r.y, t), br = transformPoint(r.x + r.w, r.y + r.h, t); return { x: tl.x, y: tl.y, w: br.x - tl.x, h: br.y - tl.y, row: r.row, col: r.col }; }
        // マーク1つの濃さは、変換した中心のまわりの内側(縁の線を除く)で測る。紙が傾いていても、中心は正しい位置に来る。
        function markCellSampleRegion(cell, t) {
            const c = transformPoint(cell.x + cell.w / 2, cell.y + cell.h / 2, t);
            const right = transformPoint(cell.x + cell.w, cell.y + cell.h / 2, t), left = transformPoint(cell.x, cell.y + cell.h / 2, t);
            const bottom = transformPoint(cell.x + cell.w / 2, cell.y + cell.h, t), top = transformPoint(cell.x + cell.w / 2, cell.y, t);
            const w = Math.hypot(right.x - left.x, right.y - left.y) * 0.6, h = Math.hypot(bottom.x - top.x, bottom.y - top.y) * 0.6;
            return { x: c.x - w / 2, y: c.y - h / 2, w, h };
        }
        function readEntryNumber(markCells, t) {
            const rows = [[], [], []];
            markCells.forEach(c => { if (c.row === undefined) return; rows[c.row][c.col] = getMeanDarkness(markCellSampleRegion(c, t)); });
            return CIQScanReading.decideEntryNumber(rows);
        }
        function getMeanDarkness(r) { const x = Math.round(Math.max(0, r.x)), y = Math.round(Math.max(0, r.y)), w = Math.max(1, Math.round(Math.min(r.w, workCanvas.width - x))), h = Math.max(1, Math.round(Math.min(r.h, workCanvas.height - y))); const d = workCtx.getImageData(x, y, w, h); let t = 0; for (let i = 0; i < d.data.length; i += 4)t += (255 - (d.data[i] + d.data[i + 1] + d.data[i + 2]) / 3); return t / (d.data.length / 4); }
        // 答案一覧
