// admin_settings.js — プロジェクト設定・エクスポート・削除・オンボーディング

        // 問題数を変えると、読み取りの座標(問題数から計算する)が変わる。次の2つの場合に取り返しがつかなくなるので、
        // 変えるときは必ず確認する(答案が無くても出す)。
        //  ・答案がすでに保存されている: 読み取り済みの答案の解答欄の位置が合わなくなる
        //  ・解答用紙をすでに印刷している: 印刷した用紙の問題数と、読み取りの問題数が食い違う
        // 答案の件数を取得できないときは、保存されている可能性ありとして確認する。
        window.confirmQuestionCountChange = async function(nextValue) {
            const current = totalQuestions;
            if (nextValue === current) return true;
            let pageCount = -1;
            try {
                pageCount = (await CIQSupabaseAPI.listAnswerPages(projectId)).length;
            } catch (e) {
                console.warn('答案の件数を取得できませんでした:', e);
            }
            // 答案が読み込まれたあとは、サーバーが変更を断る(読み取り済みの解答欄の位置が合わなくなるため)。
            // 先に「答案と採点を消す」(危険な操作)を実行してもらう。
            if (pageCount !== 0) {
                showAdminToast('答案が読み込まれているため、問題数は変えられません。変えるには、下の「危険な操作」の「答案と採点を消す」を先に実行してください。', 'error', 8000);
                return false;
            }
            return showConfirm(
                `問題数を ${current} 問から ${nextValue} 問に変えます。すでに解答用紙を印刷している場合は、印刷した用紙の問題数と食い違うと、読み取りの位置が合わなくなります。\n\n変更しますか？`,
                '変更する',
            );
        };

        window.adjustNumberInput = async function(id, delta) {
            const input = document.getElementById(id);
            if (!input) return;
            const previous = input.value;
            let val = parseInt(input.value) || 0;
            const min = parseInt(input.min);
            const max = parseInt(input.max);
            val += delta;
            if (!isNaN(min) && val < min) val = min;
            if (!isNaN(max) && val > max) val = max;

            // 問題数だけは、答案が保存済みなら先に確認する(承認されなければ何も変えない)
            if (id === 'question-count' && !(await confirmQuestionCountChange(val))) return;

            input.value = val;

            const event = new Event('change', { bubbles: true });
            input.dispatchEvent(event);

            // 問題数変更時はSupabaseにも同期
            if (id === 'question-count') {
                try {
                    await CIQSupabaseAPI.updateProject(projectId, { question_count: val });
                    totalQuestions = val;
                    showAdminToast(`問題数を ${val} 問に変更しました。`, 'success');
                } catch (e) {
                    console.error('問題数の同期失敗:', e);
                    input.value = previous;   // 保存できなかったので表示を元に戻す
                    showAdminToast('問題数を保存できませんでした。（詳細：' + errorDetail(e) + '）');
                }
            }
        };


        // 問題数の欄に数字を直接入れたときも、ボタンと同じ流れ(確認→保存)にする。
        // これが無いと、入力しても何も起きず、欄の数字だけが変わって、実際の問題数は元のままになる。
        document.getElementById('question-count')?.addEventListener('change', async (event) => {
            if (!event.isTrusted) return;   // adjustNumberInput が送る change(ボタンの操作)は、そちらで処理済み
            const input = event.currentTarget;
            const typed = parseInt(input.value, 10);
            const min = parseInt(input.min, 10);
            const max = parseInt(input.max, 10);
            const revert = () => { input.value = totalQuestions; };
            if (!Number.isInteger(typed) || typed < min || typed > max || typed % 10 !== 0) {
                showAdminToast(`問題数は${min}以上${max}以下の10の倍数で指定してください。`);
                revert();
                return;
            }
            if (typed === totalQuestions) return;
            await window.adjustNumberInput('question-count', 0);
            if (totalQuestions !== typed) revert();   // 取りやめ・保存の失敗のときは、実際の問題数に戻す
        });

        // ============================
        // 設定更新処理
        // ============================

        function setMemberTableMessage(tbody, message, className = 'td-loading') {
            tbody.textContent = '';
            const tr = document.createElement('tr');
            const td = document.createElement('td');
            td.colSpan = 4;
            td.className = className;
            td.textContent = message;
            tr.appendChild(td);
            tbody.appendChild(tr);
        }

        function appendMemberActionButton(container, options) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = `btn ${options.variant || 'secondary'}`;
            button.disabled = Boolean(options.disabled);
            if (options.icon) {
                const icon = createIcon(options.icon);
                button.appendChild(icon);
                button.appendChild(document.createTextNode(' '));
            }
            button.appendChild(document.createTextNode(options.label));
            button.addEventListener('click', options.onClick);
            container.appendChild(button);
        }

        let projectMembersRefreshTimer = 0;
        let projectMembersLoading = false;

        function appendProjectMemberRow(tbody, member, currentUserId) {
            const roleLabel = member.role === 'owner' ? '所有者' : member.role === 'admin' ? '管理者' : '採点者';
            const statusLabel = member.status === 'removed' ? '無効' : '有効';
            const isSelf = member.user_id === currentUserId;
            const canChange = member.role !== 'owner' && !isSelf;

            const tr = document.createElement('tr');
            if (member.status === 'removed') tr.className = 'member-row-removed';

            [member.display_name || member.invited_email || '-', roleLabel].forEach((text) => {
                const td = document.createElement('td');
                td.textContent = text;
                tr.appendChild(td);
            });
            // 状態は、ほかの表（参加者一覧・招待）と同じく、バッジで見せる。薄くする行でも、状態は薄くしない
            const memberStateTd = document.createElement('td');
            memberStateTd.classList.add('cell-status');
            memberStateTd.appendChild(createBadge(member.status === 'removed' ? 'badge muted' : 'badge success', statusLabel));
            tr.appendChild(memberStateTd);

            const actionTd = document.createElement('td');
            actionTd.classList.add('cell-status');
            actionTd.classList.add('member-action-cell');
            const actionGroup = document.createElement('div');
            actionGroup.className = 'member-action-group';
            // 押せない操作は出さない（所有者と自分の行には、操作がない）
            if (member.status === 'removed') {
                if (!isSelf) {
                    appendMemberActionButton(actionGroup, {
                        label: '復帰',
                        icon: 'rotate-left',
                        onClick: () => restoreProjectMember(member.id),
                    });
                }
            } else if (canChange) {
                appendMemberActionButton(actionGroup, {
                    label: member.role === 'admin' ? '採点者へ' : '管理者へ',
                    onClick: () => changeProjectMemberRole(member.id, member.role === 'admin' ? 'scorer' : 'admin'),
                });
                appendMemberActionButton(actionGroup, {
                    label: 'キック',
                    icon: 'user-xmark',
                    variant: 'danger',
                    onClick: () => removeProjectMember(member.id),
                });
            }
            actionTd.appendChild(actionGroup);
            tr.appendChild(actionTd);
            tbody.appendChild(tr);
        }

        function setTableMessage(tbody, colspan, message, className = 'td-loading') {
            tbody.textContent = '';
            const tr = document.createElement('tr');
            const td = document.createElement('td');
            td.colSpan = colspan;
            td.className = className;
            td.textContent = message;
            tr.appendChild(td);
            tbody.appendChild(tr);
        }

        function getCachedAdminEntries() {
            const cached = Object.values(window._entriesRaw || {});
            if (!cached.length) return null;
            return cached.sort((a, b) => Number(a.entry_number || a.entryNumber || 0) - Number(b.entry_number || b.entryNumber || 0));
        }

        function yieldToBrowser() {
            return new Promise(resolve => setTimeout(resolve, 0));
        }

        function generateAdminEntryPassword() {
            const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
            return AppCrypto.randomString(8, chars);
        }

        let lastAdminEntryReceipt = null;
        let lastAdminEntryReceiptUrl = '';
        let adminEntryReturnFocus = null;
        let adminEntryWasScrollLocked = false;
        let adminEntrySubmitting = false;

        function getAdminEntryModal() {
            return document.getElementById('admin-entry-modal');
        }

        function setAdminEntryStatus(message, type = '') {
            const el = document.getElementById('admin-entry-status');
            if (!el) return;
            if (message) setPageMessage(el, message, type || 'info');
            else clearPageMessage(el);
        }

        function setAdminEntrySubmitting(isSubmitting) {
            adminEntrySubmitting = Boolean(isSubmitting);
            const submit = document.getElementById('admin-entry-submit');
            if (!submit) return;
            submit.disabled = isSubmitting;
            submit.textContent = '';
            const icon = createIcon(isSubmitting ? 'spinner' : 'plus');
            submit.append(icon, document.createTextNode(isSubmitting ? ' 追加中…' : ' 追加する'));
        }

        function resetAdminEntryForm() {
            document.getElementById('admin-entry-form')?.reset();
            document.getElementById('admin-entry-form')?.classList.remove('u-hidden');
            document.getElementById('admin-entry-result')?.classList.add('u-hidden');
            document.getElementById('admin-entry-receipt-image')?.setAttribute('hidden', '');
            if (lastAdminEntryReceiptUrl) URL.revokeObjectURL(lastAdminEntryReceiptUrl);
            lastAdminEntryReceipt = null;
            lastAdminEntryReceiptUrl = '';
            ['admin-entry-result-number', 'admin-entry-result-status', 'admin-entry-result-password'].forEach((id) => {
                const el = document.getElementById(id);
                if (el) el.textContent = '';
            });
            const receiptStatus = document.getElementById('admin-entry-receipt-status');
            if (receiptStatus) {
                setPageMessage(receiptStatus, '二次元コード入り控え画像を生成しています…', 'info');
            }
            setAdminEntryStatus('');
            setAdminEntrySubmitting(false);
        }

        function openAdminEntryModal() {
            const modal = getAdminEntryModal();
            if (!modal) return;
            adminEntryReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            adminEntryWasScrollLocked = document.body.classList.contains('body-scroll-locked');
            resetAdminEntryForm();
            modal.hidden = false;
            document.body.classList.add('body-scroll-locked');
            modal.addEventListener('keydown', handleAdminEntryModalKeydown);
            if (modal.dataset.backdropBound !== 'true') {
                modal.dataset.backdropBound = 'true';
                modal.addEventListener('click', (event) => {
                    if (event.target === modal) closeAdminEntryModal();
                });
            }
            requestAnimationFrame(() => modal.classList.add('visible'));
            document.getElementById('admin-entry-family-name')?.focus();
        }

        function handleAdminEntryModalKeydown(event) {
            const modal = getAdminEntryModal();
            const dialog = modal?.querySelector('[role="dialog"]');
            if (!modal || !dialog) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                closeAdminEntryModal();
                return;
            }
            if (typeof trapFocusWithin === 'function') trapFocusWithin(event, dialog);
        }

        function canDismissAdminEntryModal() {
            const resultVisible = !document.getElementById('admin-entry-result')?.classList.contains('u-hidden');
            return !adminEntrySubmitting && !resultVisible;
        }

        function closeAdminEntryModal(force = false) {
            const modal = getAdminEntryModal();
            if (!modal) return;
            if (!force && !canDismissAdminEntryModal()) {
                if (adminEntrySubmitting) {
                    setAdminEntryStatus('参加者を追加しています。お待ちください。', 'info');
                }
                return;
            }
            modal.removeEventListener('keydown', handleAdminEntryModalKeydown);
            modal.classList.remove('visible');
            setTimeout(() => {
                modal.hidden = true;
                resetAdminEntryForm();
                if (!adminEntryWasScrollLocked) document.body.classList.remove('body-scroll-locked');
                if (adminEntryReturnFocus?.isConnected) adminEntryReturnFocus.focus();
                adminEntryReturnFocus = null;
            }, 160);
        }

        function finishAdminEntryFlow() {
            closeAdminEntryModal(true);
        }

        function buildAdminEntryLinks() {
            const baseUrl = new URL('.', window.location.href);
            return {
                myUrl: new URL(`my.html?pid=${encodeURIComponent(projectId)}`, baseUrl).href,
                entryListUrl: new URL(`entry_list.html?pid=${encodeURIComponent(projectId)}`, baseUrl).href,
            };
        }

        function buildAdminEntryTemplateText(receipt = lastAdminEntryReceipt) {
            if (!receipt) return '';
            return [
                `${receipt.familyName} ${receipt.firstName} 様`,
                '',
                `${receipt.projectName} に代理でエントリーしました。`,
                `受付番号：${receipt.entryNumber}`,
                ...(receipt.status === 'waitlist' ? ['状態：キャンセル待ち'] : []),
                `パスワード：${receipt.password}`,
                '',
                '受付には、別途送付する二次元コード画像が必要です。',
                'この画像とパスワードは大会当日まで保管してください。',
                '',
                `マイエントリーで、内容の確認と変更ができます：${receipt.myUrl}`,
                `エントリーリスト：${receipt.entryListUrl}`,
            ].join('\n');
        }

        async function copyAdminEntryTemplate(button) {
            const text = buildAdminEntryTemplateText();
            if (!text) return;
            // 他のコピーと同じ動作（ボタンがチェック印と「コピーしました」に変わる）
            await window.copyText(text, button);
        }

        function drawRoundedRect(ctx, x, y, w, h, r) {
            const radius = Math.min(r, w / 2, h / 2);
            ctx.beginPath();
            ctx.moveTo(x + radius, y);
            ctx.arcTo(x + w, y, x + w, y + h, radius);
            ctx.arcTo(x + w, y + h, x, y + h, radius);
            ctx.arcTo(x, y + h, x, y, radius);
            ctx.arcTo(x, y, x + w, y, radius);
            ctx.closePath();
        }

        function drawReceiptText(ctx, text, x, y, maxWidth, lineHeight) {
            const chars = String(text || '').split('');
            let line = '';
            let currentY = y;
            for (const char of chars) {
                const next = line + char;
                if (ctx.measureText(next).width > maxWidth && line) {
                    ctx.fillText(line, x, currentY);
                    line = char;
                    currentY += lineHeight;
                } else {
                    line = next;
                }
            }
            if (line) ctx.fillText(line, x, currentY);
            return currentY;
        }

        function loadImageFromBlob(blob) {
            return new Promise((resolve, reject) => {
                const url = URL.createObjectURL(blob);
                const image = new Image();
                image.onload = () => {
                    URL.revokeObjectURL(url);
                    resolve(image);
                };
                image.onerror = () => {
                    URL.revokeObjectURL(url);
                    reject(new Error('二次元コード画像を読み込めませんでした。'));
                };
                image.src = url;
            });
        }

        // 控え画像は、参加者に届くメール(supabase/functions/send-email の entryConfirmation)と同じ見た目・同じ並びにする。
        function wrapReceiptLines(ctx, text, maxWidth) {
            const lines = [];
            let line = '';
            for (const char of String(text || '')) {
                if (ctx.measureText(line + char).width > maxWidth && line) {
                    lines.push(line);
                    line = char;
                } else {
                    line += char;
                }
            }
            if (line) lines.push(line);
            return lines;
        }

        async function renderAdminEntryReceiptImage(receipt, qrSvg) {
            const textFont = '-apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, "Hiragino Kaku Gothic ProN", "Hiragino Sans", Meiryo, sans-serif';
            const monoFont = '"SF Mono", SFMono-Regular, Menlo, Consolas, "Courier New", monospace';
            const qrImage = await loadImageFromBlob(new Blob([qrSvg], { type: 'image/svg+xml;charset=utf-8' }));
            const WIDTH = 900;
            const CARD_X = 50;
            const CARD_W = WIDTH - CARD_X * 2;
            const PAD = 48;
            const INNER_X = CARD_X + PAD;
            const INNER_W = CARD_W - PAD * 2;
            const isWaitlist = receipt.status === 'waitlist';
            const status = isWaitlist ? 'キャンセル待ち' : '参加';
            const person = `${receipt.familyName || ''} ${receipt.firstName || ''}`.trim();
            const panelTone = isWaitlist
                ? { label: '注意', color: '#bf6a02', border: '#f4d7a2', message: '現在はキャンセル待ちです。繰り上がった場合は別途お知らせします。' }
                : { label: '完了', color: '#248a3d', border: '#b8e8c4', message: 'エントリーを受け付けました。' };
            const infoMessage = 'この画像には受付二次元コードが含まれます。大会当日まで保存してください。';

            // 高さは中身に合わせて決める(メールと同じ並び)
            const measure = document.createElement('canvas').getContext('2d');
            measure.font = `600 22px ${textFont}`;
            // 文ごとに改行して、行末に数文字だけ残らないようにする
            const wrapBySentence = (text) => text.split('。').filter(Boolean)
                .flatMap(sentence => wrapReceiptLines(measure, `${sentence}。`, INNER_W - 48));
            const panelLines = wrapBySentence(panelTone.message);
            const infoLines = wrapBySentence(infoMessage);
            const panelHeight = (message) => 24 + 26 + message.length * 34 + 22;

            const canvas = document.createElement('canvas');
            canvas.width = WIDTH;
            let y = 0;
            const layout = {};
            y = 235; layout.cardTop = y;
            y += PAD; layout.personY = y + 26;
            y += person ? 60 : 0;
            layout.panelTop = y; y += panelHeight(panelLines) + 24;
            layout.numberTop = y; y += 150 + 24;
            layout.detailsTop = y; y += 2 * 66 + 18;
            layout.noteY = y + 20; y += 44 + 16;
            layout.qrTop = y; y += 40 + 280 + 24 + 28 + 14 + 24 + 40 + 24;
            layout.infoTop = y; y += panelHeight(infoLines);
            y += PAD; layout.cardBottom = y;
            layout.footerY = y + 62;
            canvas.height = layout.footerY + 50;
            const ctx = canvas.getContext('2d');

            try { await document.fonts.ready; } catch (_) {}

            ctx.fillStyle = '#f2f2f7';
            ctx.fillRect(0, 0, canvas.width, canvas.height);

            // 見出し: 大会名(大)と、メールの種類(小)
            ctx.textAlign = 'center';
            ctx.fillStyle = '#111113';
            let titleSize = 56;
            ctx.font = `800 ${titleSize}px ${textFont}`;
            while (titleSize > 28 && ctx.measureText(receipt.projectName).width > WIDTH - 100) {
                titleSize -= 2;
                ctx.font = `800 ${titleSize}px ${textFont}`;
            }
            ctx.fillText(receipt.projectName, WIDTH / 2, 110);
            ctx.fillStyle = '#5f6067';
            ctx.font = `600 24px ${textFont}`;
            ctx.fillText('エントリー完了', WIDTH / 2, 165);

            // 白いカード
            ctx.fillStyle = '#ffffff';
            drawRoundedRect(ctx, CARD_X, layout.cardTop, CARD_W, layout.cardBottom - layout.cardTop, 34);
            ctx.fill();
            ctx.strokeStyle = '#d9d9df';
            ctx.lineWidth = 2;
            ctx.stroke();

            const drawPanel = (top, lines, tone) => {
                const height = panelHeight(lines);
                ctx.fillStyle = '#f8f8fb';
                drawRoundedRect(ctx, INNER_X, top, INNER_W, height, 24);
                ctx.fill();
                ctx.strokeStyle = tone.border;
                ctx.lineWidth = 2;
                ctx.stroke();
                ctx.textAlign = 'left';
                ctx.fillStyle = tone.color;
                ctx.font = `800 18px ${textFont}`;
                ctx.fillText(tone.label, INNER_X + 24, top + 24 + 18);
                ctx.fillStyle = '#111113';
                ctx.font = `600 22px ${textFont}`;
                lines.forEach((line, index) => ctx.fillText(line, INNER_X + 24, top + 24 + 26 + 24 + index * 34));
            };

            ctx.textAlign = 'left';
            if (person) {
                ctx.fillStyle = '#111113';
                ctx.font = `500 26px ${textFont}`;
                ctx.fillText(`${person} 様`, INNER_X, layout.personY);
            }
            drawPanel(layout.panelTop, panelLines, panelTone);

            // 受付番号(大きく)
            ctx.fillStyle = '#f8f8fb';
            drawRoundedRect(ctx, INNER_X, layout.numberTop, INNER_W, 150, 28);
            ctx.fill();
            ctx.strokeStyle = '#d9d9df';
            ctx.stroke();
            ctx.textAlign = 'center';
            ctx.fillStyle = '#5f6067';
            ctx.font = `800 18px ${textFont}`;
            ctx.fillText('受付番号', WIDTH / 2, layout.numberTop + 46);
            ctx.fillStyle = '#111113';
            ctx.font = `800 64px ${monoFont}`;
            ctx.fillText(String(receipt.entryNumber), WIDTH / 2, layout.numberTop + 114);

            // パスワードと状態の表
            ctx.fillStyle = '#ffffff';
            drawRoundedRect(ctx, INNER_X, layout.detailsTop, INNER_W, 2 * 66, 24);
            ctx.fill();
            ctx.strokeStyle = '#d9d9df';
            ctx.stroke();
            [['パスワード', receipt.password], ['状態', status]].forEach(([label, value], index) => {
                const rowY = layout.detailsTop + index * 66;
                ctx.textAlign = 'left';
                ctx.fillStyle = '#5f6067';
                ctx.font = `700 20px ${textFont}`;
                ctx.fillText(label, INNER_X + 24, rowY + 42);
                ctx.textAlign = 'right';
                ctx.fillStyle = '#111113';
                ctx.font = `700 24px ${monoFont}`;
                ctx.fillText(String(value), INNER_X + INNER_W - 24, rowY + 42);
                if (index === 0) {
                    ctx.strokeStyle = '#d9d9df';
                    ctx.beginPath();
                    ctx.moveTo(INNER_X, rowY + 66);
                    ctx.lineTo(INNER_X + INNER_W, rowY + 66);
                    ctx.stroke();
                }
            });
            ctx.textAlign = 'left';
            ctx.fillStyle = '#5f6067';
            ctx.font = `400 19px ${textFont}`;
            ctx.fillText('パスワードはマイエントリー、編集、キャンセルなどに使用します。', INNER_X, layout.noteY);

            // 二次元コード
            const qrCardH = 40 + 280 + 24 + 28 + 14 + 24 + 40;
            ctx.fillStyle = '#ffffff';
            drawRoundedRect(ctx, INNER_X, layout.qrTop, INNER_W, qrCardH, 30);
            ctx.fill();
            ctx.strokeStyle = '#d9d9df';
            ctx.stroke();
            ctx.drawImage(qrImage, (WIDTH - 280) / 2, layout.qrTop + 40, 280, 280);
            ctx.textAlign = 'center';
            ctx.fillStyle = '#111113';
            ctx.font = `800 22px ${textFont}`;
            ctx.fillText('受付用二次元コード', WIDTH / 2, layout.qrTop + 40 + 280 + 24 + 22);
            ctx.fillStyle = '#5f6067';
            ctx.font = `400 19px ${textFont}`;
            ctx.fillText('受付で提示してください。', WIDTH / 2, layout.qrTop + 40 + 280 + 24 + 22 + 14 + 22);

            drawPanel(layout.infoTop, infoLines, { label: '確認', color: '#5f6067', border: '#d9d9df' });

            // フッター
            ctx.textAlign = 'center';
            ctx.fillStyle = '#8a8b93';
            ctx.font = `400 18px ${textFont}`;
            ctx.fillText('Powered by CIQ', WIDTH / 2, layout.footerY);

            return new Promise((resolve, reject) => {
                canvas.toBlob((blob) => {
                    if (blob) resolve(blob);
                    else reject(new Error('控え画像を生成できませんでした。'));
                }, 'image/png');
            });
        }

        function setAdminEntryReceiptStatus(message, type = 'info') {
            const status = document.getElementById('admin-entry-receipt-status');
            if (!status) return;
            setPageMessage(status, message, type);
        }

        async function prepareAdminEntryReceipt(receipt) {
            const image = document.getElementById('admin-entry-receipt-image');
            try {
                const qrSvg = await CIQSupabaseAPI.getAdminEntryQrSvg(projectId, receipt.entryId);
                const blob = await renderAdminEntryReceiptImage(receipt, qrSvg);
                if (lastAdminEntryReceiptUrl) URL.revokeObjectURL(lastAdminEntryReceiptUrl);
                lastAdminEntryReceiptUrl = URL.createObjectURL(blob);
                receipt.imageBlob = blob;
                lastAdminEntryReceipt = receipt;
                if (image) {
                    image.src = lastAdminEntryReceiptUrl;
                    image.hidden = false;
                }
                setAdminEntryReceiptStatus('二次元コード入り控え画像を生成しました。', 'success');
            } catch (e) {
                setAdminEntryReceiptStatus(describeError(e, '二次元コード入り控え画像を生成できませんでした。'), 'error');
            }
        }

        function downloadAdminEntryReceipt() {
            if (!lastAdminEntryReceipt?.imageBlob) {
                showAdminToast('控え画像がまだ生成されていません。', 'error');
                return;
            }
            const a = document.createElement('a');
            a.href = URL.createObjectURL(lastAdminEntryReceipt.imageBlob);
            a.download = `ciq-entry-${lastAdminEntryReceipt.entryNumber}.png`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        }

        function getAdminEntryValue(id) {
            return document.getElementById(id)?.value?.trim() || '';
        }

        function validateAdminEntryForm(values) {
            if (!isValidEmailAddress(values.email)) {
                return '正しいメールアドレスを入力してください。全角の文字や空白が入っていないか確認してください。';
            }
            if (!/^[ァ-ヴー]+$/.test(values.familyNameKana) || !/^[ァ-ヴー]+$/.test(values.firstNameKana)) {
                return 'カナは全角カタカナで入力してください。';
            }
            return '';
        }

        function readAdminEntryForm() {
            return {
                email: normalizeEmailInput(getAdminEntryValue('admin-entry-email')),
                familyName: getAdminEntryValue('admin-entry-family-name'),
                firstName: getAdminEntryValue('admin-entry-first-name'),
                familyNameKana: getAdminEntryValue('admin-entry-family-kana'),
                firstNameKana: getAdminEntryValue('admin-entry-first-kana'),
                affiliation: getAdminEntryValue('admin-entry-affiliation'),
                grade: getAdminEntryValue('admin-entry-grade'),
                entryName: getAdminEntryValue('admin-entry-entry-name'),
                message: getAdminEntryValue('admin-entry-public-message'),
                inquiry: getAdminEntryValue('admin-entry-inquiry'),
                isChubu: document.getElementById('admin-entry-chubu')?.checked === true,
            };
        }

        async function submitAdminEntryForm(event) {
            event?.preventDefault();
            const form = document.getElementById('admin-entry-form');
            // ブラウザの検証は全角の文字を弾くので、その前に半角へ直す(参加者のエントリー画面と同じ)。
            const emailInput = document.getElementById('admin-entry-email');
            if (emailInput) emailInput.value = normalizeEmailInput(emailInput.value);
            if (form && !form.reportValidity()) return;
            const values = readAdminEntryForm();
            const validationMessage = validateAdminEntryForm(values);
            if (validationMessage) {
                setAdminEntryStatus(validationMessage, 'error');
                return;
            }

            setAdminEntrySubmitting(true);
            setAdminEntryStatus('参加者を追加しています…', 'info');
            const password = generateAdminEntryPassword();
            try {
                const settings = await CIQSupabaseAPI.getPublicSettings(projectId);
                const publicKeyJwk = settings?.publicKey;
                if (!publicKeyJwk) throw new Error('暗号鍵を取得できませんでした。ページを再読み込みして、もう一度お試しください。');

                const emailHash = await AppCrypto.hashPassword(values.email.toLowerCase());
                const passwordHash = await AppCrypto.hashPassword(password);
                const piiData = { ...values };
                const encryptedPII = await AppCrypto.encryptRSA(JSON.stringify(piiData), publicKeyJwk);
                const entry = await CIQSupabaseAPI.adminCreateEntry({
                    projectId,
                    encryptedPii: encryptedPII,
                    emailHash,
                    disclosurePasswordHash: passwordHash,
                    publicProfile: {
                        entryName: values.entryName,
                        affiliation: values.affiliation,
                        grade: values.grade,
                        message: values.message,
                        inquiry: values.inquiry,
                        isChubu: values.isChubu,
                    },
                });

                document.getElementById('admin-entry-form')?.classList.add('u-hidden');
                document.getElementById('admin-entry-result')?.classList.remove('u-hidden');
                document.getElementById('admin-entry-result-number').textContent = padNum(entry.entry_number || entry.entryNumber);
                document.getElementById('admin-entry-result-status').textContent = entry.status === 'waitlist' ? 'キャンセル待ち' : '参加';
                document.getElementById('admin-entry-result-password').textContent = password;
                const { myUrl, entryListUrl } = buildAdminEntryLinks();
                const receipt = {
                    projectName: adminProjectName || projectId,
                    entryId: entry.id,
                    entryNumber: padNum(entry.entry_number || entry.entryNumber),
                    status: entry.status,
                    password,
                    familyName: values.familyName,
                    firstName: values.firstName,
                    myUrl,
                    entryListUrl,
                    imageBlob: null,
                };
                lastAdminEntryReceipt = receipt;
                prepareAdminEntryReceipt(receipt);
                setAdminEntryStatus('');
                window._entriesRaw = null;
                await loadAdminEntries();
                updateAdminOverview();
                showAdminToast('参加者を追加しました。', 'success');
            } catch (e) {
                setAdminEntryStatus(describeError(e, '参加者を追加できませんでした。'), 'error');
            } finally {
                setAdminEntrySubmitting(false);
            }
        }

        async function loadProjectMembers() {
            const tbody = document.getElementById('project-members-tbody');
            if (!tbody || projectMembersLoading) return;
            projectMembersLoading = true;
            if (!tbody.children.length) setMemberTableMessage(tbody, '読み込み中…');
            try {
                const currentSession = await CIQSupabaseAPI.getSession();
                const currentUserId = currentSession?.user?.id || '';
                const members = await CIQSupabaseAPI.listProjectMembers(projectId);
                if (!members.length) {
                    setMemberTableMessage(tbody, 'メンバーがいません。');
                    return;
                }
                tbody.textContent = '';
                members.forEach(member => appendProjectMemberRow(tbody, member, currentUserId));
            } catch (e) {
                setMemberTableMessage(tbody, `読み込めませんでした。（詳細：${errorDetail(e)}）`, 'td-loading-error');
            } finally {
                projectMembersLoading = false;
            }
        }

        // ---- 採点者招待リンク(AB-1) ----
        // 平文トークンは発行直後の応答にしか存在しない(DBには HMAC のみ保存)。
        // そのため一覧では URL を再表示できず、必要なら新しく発行する運用にしている。

        // 招待リンクの操作の結果は、ほかの操作と同じトースト(と通知センター)で伝える。画面内に別の表示を出さない。
        function setInviteStatus(message, type = '') {
            if (message) showAdminToast(message, type || 'info');
        }

        function inviteUrlFor(token) {
            return new URL(`join.html?t=${encodeURIComponent(token)}`, location.href).href;
        }

        function inviteState(invite) {
            if (invite.revoked_at) return { label: '無効', className: 'is-revoked' };
            if (new Date(invite.expires_at).getTime() <= Date.now()) return { label: '無効', className: 'is-expired' };
            if (Number(invite.use_count) >= Number(invite.max_uses)) return { label: '無効', className: 'is-expired' };
            return { label: '有効', className: 'is-active' };
        }

        function appendInviteRow(tbody, invite) {
            const tr = document.createElement('tr');
            const state = inviteState(invite);
            const cells = [
                new Date(invite.created_at).toLocaleString('ja-JP'),
                `${invite.use_count} / ${invite.max_uses}`,
                new Date(invite.expires_at).toLocaleString('ja-JP'),
            ];
            cells.forEach((text) => {
                const td = document.createElement('td');
                td.textContent = text;
                tr.appendChild(td);
            });
            // 状態は、ほかの表と同じく、バッジで見せる（使える招待だけ緑、使えない招待は灰色）
            const inviteStateTd = document.createElement('td');
            inviteStateTd.appendChild(createBadge(
                state.className === 'is-active' ? 'badge success' : 'badge muted',
                state.label,
            ));
            tr.appendChild(inviteStateTd);
            const actionTd = document.createElement('td');
            actionTd.className = 'invite-action-cell';
            // 無効化できるのは、まだ使える招待だけ（期限切れ・上限到達・無効にしたものは、もう使えないので出さない）
            if (state.className === 'is-active') {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'btn danger';
                button.append(createIcon('ban'), document.createTextNode(' 無効化'));
                button.addEventListener('click', () => revokeInvite(invite.id, button));
                actionTd.appendChild(button);
            }
            tr.appendChild(actionTd);
            tbody.appendChild(tr);
        }

        async function loadScorerInvites() {
            const tbody = document.getElementById('invite-tbody');
            if (!tbody) return;
            try {
                const invites = await CIQSupabaseAPI.listScorerInvites(projectId);
                tbody.textContent = '';
                if (!invites.length) {
                    setTableMessage(tbody, 5, 'まだ招待リンクはありません。', 'td-empty');
                    return;
                }
                invites.forEach((invite) => appendInviteRow(tbody, invite));
            } catch (e) {
                setTableMessage(tbody, 5, '招待リンクを取得できませんでした。', 'td-error');
                console.warn('招待一覧の取得に失敗:', e);
            }
        }

        async function revokeInvite(inviteId, button) {
            const ok = await showConfirm('この招待リンクを無効化します。以後このリンクからは参加できません。', '無効化する');
            if (!ok) return;
            if (button) button.disabled = true;
            try {
                await CIQSupabaseAPI.revokeScorerInvite(inviteId);
                setInviteStatus('招待リンクを無効化しました。', 'success');
                await loadScorerInvites();
            } catch (e) {
                setInviteStatus('招待リンクを無効化できませんでした。（詳細：' + errorDetail(e) + '）', 'error');
                if (button) button.disabled = false;
            }
        }

        async function createScorerInvite() {
            const button = document.getElementById('invite-create-btn');
            const maxInput = document.getElementById('invite-max-uses');
            const maxUses = Number(maxInput?.value);
            if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 500) {
                setInviteStatus('上限人数を、1以上500以下の整数で入力してください。', 'error');
                return;
            }
            if (button) button.disabled = true;
            setInviteStatus('招待リンクを発行しています…');
            try {
                const invite = await CIQSupabaseAPI.createScorerInvite(projectId, maxUses);
                const url = inviteUrlFor(invite.token);
                const box = document.getElementById('invite-new');
                const field = document.getElementById('invite-new-url');
                if (field) field.value = url;
                box?.classList.remove('u-hidden');
                setInviteStatus('招待リンクを発行しました。この場でコピーしてください。再表示できません。', 'success');
                await loadScorerInvites();
            } catch (e) {
                setInviteStatus('招待リンクを発行できませんでした。（詳細：' + errorDetail(e) + '）', 'error');
            } finally {
                if (button) button.disabled = false;
            }
        }

        function setupScorerInvites() {
            document.getElementById('invite-create-btn')?.addEventListener('click', createScorerInvite);
            document.getElementById('invite-copy-btn')?.addEventListener('click', (event) => {
                const field = document.getElementById('invite-new-url');
                if (!field?.value) return;
                // 参加者に共有するリンクのコピーと同じ動作（アイコンがチェック印に変わる）。
                window.copyText(field.value, event.currentTarget);
            });
            loadScorerInvites();
        }

        function startProjectMembersAutoRefresh() {
            if (projectMembersRefreshTimer) return;
            loadProjectMembers();
            setupScorerInvites();
            projectMembersRefreshTimer = window.setInterval(() => {
                if (document.visibilityState === 'hidden') return;
                const settingsTab = document.getElementById('tab-settings');
                if (settingsTab && !settingsTab.classList.contains('active')) return;
                loadProjectMembers();
            }, 10000);
        }

        async function changeProjectMemberRole(memberId, role) {
            try {
                await CIQSupabaseAPI.updateProjectMemberRole(memberId, role);
                showAdminToast('権限を更新しました。', 'success');
                await loadProjectMembers();
            } catch (e) {
                showAdminToast(describeError(e, '権限を更新できませんでした。'), 'error');
            }
        }

        async function removeProjectMember(memberId) {
            const ok = await showConfirm('このメンバーをキックします。キックしたメンバーは、招待リンクを使っても再参加できなくなります。', 'キック');
            if (!ok) return;
            try {
                await CIQSupabaseAPI.removeProjectMember(memberId);
                showAdminToast('メンバーをキックしました。', 'success');
                await loadProjectMembers();
            } catch (e) {
                showAdminToast(describeError(e, 'メンバーをキックできませんでした。'), 'error');
            }
        }

        async function restoreProjectMember(memberId) {
            try {
                await CIQSupabaseAPI.restoreProjectMember(memberId);
                showAdminToast('メンバーを復帰しました。', 'success');
                await loadProjectMembers();
            } catch (e) {
                showAdminToast(describeError(e, 'メンバーを復帰できませんでした。'), 'error');
            }
        }

        async function updateTerms() {
            const termsText = document.getElementById('setting-terms').value.trim();
            await CIQSupabaseAPI.updateProject(projectId, { terms: termsText || null });
            showAdminToast('参加規約を保存しました。', 'success');
        }

        // 参加規約は、書き換えたら、そのまま保存する（更新ボタンは置かない）。
        // 入力が止まって1.5秒たったとき、欄から離れたとき、貼り付けたときに、変わっていれば保存する。
        const TERMS_AUTOSAVE_MS = 1500;
        function bindTermsAutosave() {
            const area = document.getElementById('setting-terms');
            if (!area || area.dataset.autosaveBound === 'true') return;
            area.dataset.autosaveBound = 'true';
            let timer = 0;
            let saving = false;
            // 最後に保存した（または読み込んだ）内容は、area.dataset.saved に置く（admin.js が読み込み時に入れる）
            const dirty = () => area.value.trim() !== (area.dataset.saved ?? area.value.trim());
            const save = async () => {
                window.clearTimeout(timer);
                if (saving || !dirty()) return;
                const value = area.value.trim();
                saving = true;
                try {
                    await updateTerms();
                    area.dataset.saved = value;
                } catch (e) {
                    showAdminToast(describeError(e, '参加規約を保存できませんでした。'), 'error');
                } finally {
                    saving = false;
                }
                // 保存している間に、さらに書き換えられていたら、続けて保存する
                if (dirty()) timer = window.setTimeout(save, TERMS_AUTOSAVE_MS);
            };
            area.addEventListener('input', () => {
                window.clearTimeout(timer);
                timer = window.setTimeout(save, TERMS_AUTOSAVE_MS);
            });
            area.addEventListener('paste', () => window.setTimeout(save, 0));
            area.addEventListener('blur', save);
        }

        async function updateEmailSettings() {
            await CIQSupabaseAPI.updateProject(projectId, {
                notify_entry_edit: document.getElementById('setting-notify-entry-edit')?.checked !== false,
                notify_entry_cancel: document.getElementById('setting-notify-entry-cancel')?.checked !== false,
                notify_late_notice: document.getElementById('setting-notify-late-notice')?.checked !== false,
            });
            showAdminToast('メール設定を更新しました。', 'success');
        }

        function bindEmailSettingsAutosave() {
            const ids = ['setting-notify-entry-edit', 'setting-notify-entry-cancel', 'setting-notify-late-notice'];
            ids.forEach((id) => {
                const input = document.getElementById(id);
                if (!input) return;
                input.addEventListener('change', async () => {
                    const previous = !input.checked;
                    ids.forEach((targetId) => {
                        const target = document.getElementById(targetId);
                        if (target) target.disabled = true;
                    });
                    try {
                        await updateEmailSettings();
                    } catch (e) {
                        input.checked = previous;
                        showAdminToast(describeError(e, 'メール設定を更新できませんでした。'), 'error');
                    } finally {
                        ids.forEach((targetId) => {
                            const target = document.getElementById(targetId);
                            if (target) target.disabled = false;
                        });
                    }
                });
            });
        }

        function toggleMaxEntries() {
            const isOn = document.getElementById('max-entries-toggle').checked;
            const badge = document.getElementById('max-entries-status');
            const inputArea = document.getElementById('max-entries-input-area');
            if (isOn) {
                badge.textContent = document.getElementById('setting-max-entries').value + '人';
                badge.className = 'status-badge status-open';
                inputArea.classList.remove('u-hidden');
            } else {
                badge.textContent = '制限なし';
                badge.className = 'status-badge status-closed';
                inputArea.classList.add('u-hidden');
            }
            saveEntryPeriod();
        }

        function setMaxEntriesStatusSaving() {
            const badge = document.getElementById('max-entries-status');
            if (badge) {
                badge.textContent = '保存中…';
                badge.className = 'status-badge status-warning';
            }
        }


        // ============================
        // 参加者管理・エントリー管理
        // ============================
        async function toggleEntryOpen() {
            const enabled = document.getElementById('entry-open-toggle').checked;
            await CIQSupabaseAPI.updateProject(projectId, { entry_open: enabled });
            updateEntryOpenStatus();
            showAdminToast(enabled ? 'エントリー設定を更新しました。' : 'エントリーを停止しました。', 'success');
        }
        function updateEntryOpenStatus() {
            const isOpen = document.getElementById('entry-open-toggle').checked;
            const ps = document.getElementById('entry-period-start').value;
            const pe = document.getElementById('entry-period-end').value;
            const el = document.getElementById('entry-open-status');

            if (!isOpen) {
                el.textContent = '停止中';
                el.className = 'status-badge status-closed';
                window.updateAdminOverview?.();
                return;
            }

            const now = new Date();
            if (ps && new Date(ps) > now) {
                el.textContent = '開始前';
                el.className = 'status-badge status-warning';
                window.updateAdminOverview?.();
                return;
            }
            if (pe && new Date(pe) < now) {
                el.textContent = '終了';
                el.className = 'status-badge status-warning';
                window.updateAdminOverview?.();
                return;
            }

            el.textContent = 'エントリー中';
            el.className = 'status-badge status-open';
            window.updateAdminOverview?.();
        }

        async function saveEntryPeriod() {
            const start = document.getElementById('entry-period-start').value || null;
            const end = document.getElementById('entry-period-end').value || null;
            const waitlistEnd = document.getElementById('waitlist-period-end')?.value || null;
            const hasLimit = document.getElementById('max-entries-toggle').checked;
            const maxEntries = hasLimit ? (parseInt(document.getElementById('setting-max-entries').value) || 100) : 0;
            setMaxEntriesStatusSaving();
            await CIQSupabaseAPI.updateProject(projectId, {
                period_start: start ? new Date(start).toISOString() : null,
                period_end: end ? new Date(end).toISOString() : null,
                waitlist_promotion_period_end: waitlistEnd ? new Date(waitlistEnd).toISOString() : null,
                max_entries: maxEntries
            });
            // トグルONなら人数バッジも更新
            const badge = document.getElementById('max-entries-status');
            if (hasLimit) {
                badge.textContent = maxEntries + '人';
                badge.className = 'status-badge status-open';
            } else {
                badge.textContent = '制限なし';
                badge.className = 'status-badge status-closed';
            }
            showAdminToast('エントリー期間・定員を保存しました。', 'success');
        }

        function updateWaitlistPromotionDeadlineDisplay() {
            const value = document.getElementById('waitlist-period-end')?.value || '';
            const display = document.getElementById('dt-waitlist-end-display');
            if (!display) return;
            display.textContent = value ? formatDtDisplay(value) : 'エントリー終了と同じ';
        }

        async function toggleDisclosureOpen() {
            const toggle = document.getElementById('disclosure-open-toggle');
            const enabled = toggle.checked;
            if (enabled) {
                // 確定していない問題があるあいだは、有効にしても、参加者には成績が出ない(サーバーが断る)。先に知らせる。
                const rows = await CIQSupabaseAPI.listQuestionConfirmation(projectId).catch(() => null);
                const pending = rows ? rows.filter(row => !row.confirmed).length : null;
                if (pending === null || pending > 0) {
                    const reason = pending === null
                        ? '完了の状態を確認できませんでした。'
                        : `まだ完了していない問題が${pending}問あります。`;
                    const ok = await showConfirm(
                        `${reason}\n\n全問が完了するまでは、成績照会を有効にしても、参加者には「成績はまだ出ていません」と出て、点数も順位も表示されません。\n\n有効にしますか？`,
                        '有効にする',
                    );
                    if (!ok) {
                        toggle.checked = false;
                        updateDisclosureOpenStatus();
                        return;
                    }
                }
            }
            await CIQSupabaseAPI.updateProject(projectId, { disclosure_enabled: enabled });
            updateDisclosureOpenStatus();
            showAdminToast(enabled ? '成績照会を有効にしました。' : '成績照会を停止しました。', 'success');
            refreshDisclosureNoticeSection();
        }

        function updateDisclosureOpenStatus() {
            const toggle = document.getElementById('disclosure-open-toggle');
            const el = document.getElementById('disclosure-open-status');
            if (!toggle || !el) return;
            const isOpen = toggle.checked;
            const ps = document.getElementById('disclosure-period-start').value;
            const pe = document.getElementById('disclosure-period-end').value;

            if (!isOpen) {
                el.textContent = '停止中';
                el.className = 'status-badge status-closed';
                window.updateAdminOverview?.();
                return;
            }

            const now = new Date();
            if (ps && new Date(ps) > now) {
                el.textContent = '開始前';
                el.className = 'status-badge status-warning';
                window.updateAdminOverview?.();
                return;
            }
            if (pe && new Date(pe) < now) {
                el.textContent = '終了';
                el.className = 'status-badge status-warning';
                window.updateAdminOverview?.();
                return;
            }

            el.textContent = '照会中';
            el.className = 'status-badge status-open';
            window.updateAdminOverview?.();
        }

        async function saveDisclosurePeriod() {
            const start = document.getElementById('disclosure-period-start').value || null;
            const end = document.getElementById('disclosure-period-end').value || null;
            await CIQSupabaseAPI.updateProject(projectId, {
                disclosure_period_start: start ? new Date(start).toISOString() : null,
                disclosure_period_end: end ? new Date(end).toISOString() : null
            });
            updateDisclosureOpenStatus();
            showAdminToast('照会期間を保存しました。', 'success');
            refreshDisclosureNoticeSection();
        }

        // ---------- 成績照会のお知らせのメール ----------
        // 送れるかどうかと、まだ送っていない人数は、サーバーに聞く(参加者が成績を見られる条件と同じ)。
        let disclosureNoticeSending = false;
        let disclosureNoticeRefreshSeq = 0;
        async function refreshDisclosureNoticeSection() {
            const count = document.getElementById('disclosure-notice-count');
            const btn = document.getElementById('disclosure-notice-btn');
            if (!count || !btn || disclosureNoticeSending) return;
            const seq = ++disclosureNoticeRefreshSeq;
            btn.disabled = true;
            count.textContent = '読み込み中…';
            let text = '';
            let canSend = false;
            try {
                const preview = await CIQSupabaseAPI.sendDisclosureNotices(projectId, { dryRun: true });
                const pending = Number(preview?.pending) || 0;
                if (preview?.ready !== true) text = '全問の採点が完了し、成績照会が「照会中」になると送れます。';
                else if (!pending) text = 'まだ送っていない人はいません。';
                else { text = `まだ送っていない人は${pending}人です。`; canSend = true; }
            } catch (e) {
                text = describeError(e, 'まだ送っていない人数を確認できませんでした。');
            }
            // 確認のあいだに、送信か、新しい確認が始まっていたら、古い結果で上書きしない
            if (disclosureNoticeSending || seq !== disclosureNoticeRefreshSeq) return;
            count.textContent = text;
            btn.disabled = !canSend;
        }

        async function sendDisclosureNotices() {
            if (disclosureNoticeSending) return;
            const msg = document.getElementById('disclosure-notice-msg');
            const btn = document.getElementById('disclosure-notice-btn');
            const show = (text, type) => setPageMessage(msg, text, type);
            disclosureNoticeSending = true;
            if (btn) btn.disabled = true;
            let sent = 0;
            let failed = 0;
            try {
                const preview = await CIQSupabaseAPI.sendDisclosureNotices(projectId, { dryRun: true });
                const pending = Number(preview?.pending) || 0;
                if (preview?.ready !== true || !pending) return;
                if (!(await showConfirm(`${pending}人に、成績照会のお知らせのメールを送ります。よろしいですか？`, '送る'))) return;
                let after = null;
                for (;;) {
                    show(`送っています… ${sent + failed} / ${pending}`, 'info');
                    const result = await CIQSupabaseAPI.sendDisclosureNotices(projectId, { afterEntryNumber: after });
                    sent += Number(result?.sent) || 0;
                    failed += Number(result?.failed) || 0;
                    const last = result?.lastEntryNumber ?? null;
                    // 受付番号が進まないときは、同じところを繰り返さないように止める
                    if (!result?.remaining || last === null || last === after) break;
                    after = last;
                }
                show(failed
                    ? `${sent}人に送りました。${failed}人には送れませんでした。もう一度押すと、送れなかった人にだけ送ります。`
                    : `${sent}人に送りました。`, failed ? 'error' : 'success');
            } catch (e) {
                const reason = describeError(e, 'お知らせのメールを送れませんでした。');
                show(sent ? `${sent}人に送ったところで止まりました。${reason}` : reason, 'error');
            } finally {
                disclosureNoticeSending = false;
                refreshDisclosureNoticeSection();
            }
        }

        // ============================
        // Custom DateTime Picker
        // ============================
        let dtScope = 'entry'; // 'entry', 'disclosure', or 'waitlist'
        let dtTarget = null; // 'start' or 'end'
        let dtYear, dtMonth, dtDay, dtHour = 0, dtMin = 0;
        let dtHost = null;
        let dtCloseTimer = 0;
        let dtReturnFocus = null;

        function formatDtDisplay(val) {
            if (!val) return '未設定';
            const d = new Date(val);
            const mm = d.getMonth() + 1, dd = d.getDate();
            const hh = String(d.getHours()).padStart(2, '0');
            const mi = String(d.getMinutes()).padStart(2, '0');
            return `${d.getFullYear()}/${mm}/${dd} ${hh}:${mi}`;
        }

        function getPeriodPrefix(scope = dtScope) {
            if (scope === 'waitlist') return 'waitlist';
            return scope === 'disclosure' ? 'disclosure' : 'entry';
        }

        function getDtDisplayId(scope, target) {
            if (scope === 'waitlist') return `dt-waitlist-${target}-display`;
            return scope === 'disclosure' ? `dt-disclosure-${target}-display` : `dt-${target}-display`;
        }

        function getDtTriggerId(scope, target) {
            if (scope === 'waitlist') return `dt-waitlist-${target}-trigger`;
            return scope === 'disclosure' ? `dt-disclosure-${target}-trigger` : `dt-${target}-trigger`;
        }

        function placeDatePicker(picker, scope, target) {
            const trigger = document.getElementById(getDtTriggerId(scope, target));
            if (!picker || !trigger) return;
            const host = trigger.parentElement;
            if (!host) return;

            if (dtHost && dtHost !== host) dtHost.classList.remove('dt-anchor-host');
            dtHost = host;
            dtHost.classList.add('dt-anchor-host');
            dtHost.appendChild(picker);
            picker.classList.remove('align-end', 'place-above');

            const rect = trigger.getBoundingClientRect();
            const margin = 12;
            const pickerWidth = picker.offsetWidth || 300;
            const pickerHeight = picker.offsetHeight || 390;
            if (rect.left + pickerWidth > window.innerWidth - margin) picker.classList.add('align-end');
            if (rect.bottom + pickerHeight + margin > window.innerHeight && rect.top > pickerHeight + margin) {
                picker.classList.add('place-above');
            }
        }

        function getDtTimeInput() {
            return document.getElementById('dt-picker-time-input');
        }

        function normalizeTimeDigits(digits) {
            return String(digits || '').replace(/\D/g, '').slice(0, 4);
        }

        function parseTimeDigits(digits) {
            const padded = normalizeTimeDigits(digits).padStart(4, '0');
            const hour = Math.min(23, parseInt(padded.slice(0, 2), 10) || 0);
            const minute = Math.min(59, parseInt(padded.slice(2, 4), 10) || 0);
            return { hour, minute };
        }

        function formatTimeDigits(digits) {
            const time = parseTimeDigits(digits);
            return `${String(time.hour).padStart(2, '0')}:${String(time.minute).padStart(2, '0')}`;
        }

        function setDtTimeInput(hour = 0, minute = 0) {
            const input = getDtTimeInput();
            if (!input) return;
            const digits = `${String(hour).padStart(2, '0')}${String(minute).padStart(2, '0')}`;
            input.dataset.timeDigits = digits;
            input.dataset.timeFresh = 'true';
            input.value = formatTimeDigits(digits);
        }

        function readDtTimeInput() {
            const input = getDtTimeInput();
            return parseTimeDigits(input?.dataset.timeDigits || input?.value || '');
        }

        function updateDtTimeInputFromDigits(input, digits) {
            const normalized = normalizeTimeDigits(digits);
            input.dataset.timeDigits = normalized;
            input.dataset.timeFresh = 'false';
            input.value = formatTimeDigits(normalized);
        }

        function handleDtTimeKeydown(event) {
            const input = event.currentTarget;
            if (!input) return;
            if (/^\d$/.test(event.key)) {
                event.preventDefault();
                const current = input.dataset.timeFresh === 'true' ? '' : (input.dataset.timeDigits || '');
                updateDtTimeInputFromDigits(input, `${current}${event.key}`);
                return;
            }
            if (event.key === 'Backspace' || event.key === 'Delete') {
                event.preventDefault();
                const current = input.dataset.timeFresh === 'true' ? '' : (input.dataset.timeDigits || '');
                updateDtTimeInputFromDigits(input, current.slice(0, -1));
                return;
            }
            if (event.key === 'Enter') {
                event.preventDefault();
                dtConfirm();
                return;
            }
            if (event.key === 'Escape') {
                event.preventDefault();
                closeDatePicker();
                return;
            }
            if (['Tab', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
        }

        function handleDtTimePaste(event) {
            const input = event.currentTarget;
            if (!input) return;
            event.preventDefault();
            updateDtTimeInputFromDigits(input, event.clipboardData?.getData('text') || '');
        }

        function openDatePicker(scopeOrTarget, maybeTarget) {
            dtScope = maybeTarget ? scopeOrTarget : 'entry';
            dtTarget = maybeTarget || scopeOrTarget;
            dtReturnFocus = document.getElementById(getDtTriggerId(dtScope, dtTarget));
            const prefix = getPeriodPrefix(dtScope);
            const existing = document.getElementById(`${prefix}-period-${dtTarget}`).value;
            const now = existing ? new Date(existing) : new Date();
            dtYear = now.getFullYear(); dtMonth = now.getMonth();
            dtDay = now.getDate();
            dtHour = now.getHours(); dtMin = now.getMinutes();

            setDtTimeInput(dtHour, dtMin);

            renderDtDays();

            const picker = document.getElementById('dt-picker');
            window.clearTimeout(dtCloseTimer);
            picker.hidden = false;
            placeDatePicker(picker, dtScope, dtTarget);
            picker.dataset.place = picker.classList.contains('place-above') ? 'above' : 'below';
            picker.setAttribute('role', 'dialog');
            picker.setAttribute('aria-modal', 'true');
            picker.setAttribute('aria-label', '日時を選択');
            dtReturnFocus?.setAttribute('aria-expanded', 'true');
            dtReturnFocus?.setAttribute('aria-controls', picker.id);
            const overlay = document.getElementById('dt-picker-overlay');
            overlay.hidden = false;
            overlay.classList.add('active');
            requestAnimationFrame(() => {
                picker.classList.add('is-open');
                (picker.querySelector('.dt-day.selected') || getDtTimeInput() || picker).focus();
            });
        }

        function closeDatePicker() {
            const picker = document.getElementById('dt-picker');
            const overlay = document.getElementById('dt-picker-overlay');
            window.clearTimeout(dtCloseTimer);
            picker.classList.remove('is-open');
            overlay.classList.remove('active');
            dtCloseTimer = window.setTimeout(() => {
                if (picker.classList.contains('is-open')) return;
                picker.hidden = true;
                picker.classList.remove('align-end', 'place-above');
                delete picker.dataset.place;
                overlay.hidden = true;
                dtHost?.classList.remove('dt-anchor-host');
                document.body.appendChild(picker);
                dtHost = null;
            }, 160);
            dtReturnFocus?.setAttribute('aria-expanded', 'false');
            if (dtReturnFocus?.isConnected) dtReturnFocus.focus();
            dtReturnFocus = null;
        }

        function dtNavMonth(delta) {
            dtMonth += delta;
            if (dtMonth < 0) { dtMonth = 11; dtYear--; }
            if (dtMonth > 11) { dtMonth = 0; dtYear++; }
            renderDtDays();
            const picker = document.getElementById('dt-picker');
            placeDatePicker(picker, dtScope, dtTarget);
            picker.dataset.place = picker.classList.contains('place-above') ? 'above' : 'below';
        }

        function renderDtDays() {
            const months = ['1月','2月','3月','4月','5月','6月','7月','8月','9月','10月','11月','12月'];
            document.getElementById('dt-picker-month').textContent = `${dtYear}年 ${months[dtMonth]}`;

            const container = document.getElementById('dt-picker-days');
            container.textContent = '';

            const firstDay = new Date(dtYear, dtMonth, 1).getDay();
            const daysInMonth = new Date(dtYear, dtMonth + 1, 0).getDate();
            const prevDays = new Date(dtYear, dtMonth, 0).getDate();
            const today = new Date();

            // Previous month padding
            for (let i = firstDay - 1; i >= 0; i--) {
                const btn = document.createElement('button');
                btn.type = 'button'; btn.className = 'dt-day other';
                btn.textContent = prevDays - i;
                btn.disabled = true;
                container.appendChild(btn);
            }
            // Current month
            for (let d = 1; d <= daysInMonth; d++) {
                const btn = document.createElement('button');
                btn.type = 'button'; btn.className = 'dt-day';
                btn.textContent = d;
                if (d === dtDay && dtMonth === today.getMonth() && dtYear === today.getFullYear() && d === today.getDate()) {
                    btn.classList.add('today');
                } else if (d === today.getDate() && dtMonth === today.getMonth() && dtYear === today.getFullYear()) {
                    btn.classList.add('today');
                }
                const isSelected = d === dtDay;
                if (isSelected) btn.classList.add('selected');
                btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
                btn.setAttribute('aria-label', `${dtYear}年${dtMonth + 1}月${d}日`);
                btn.onclick = () => { dtDay = d; renderDtDays(); };
                container.appendChild(btn);
            }
            // Next month padding
            const totalCells = firstDay + daysInMonth;
            const remaining = (7 - totalCells % 7) % 7;
            for (let i = 1; i <= remaining; i++) {
                const btn = document.createElement('button');
                btn.type = 'button'; btn.className = 'dt-day other';
                btn.textContent = i;
                btn.disabled = true;
                container.appendChild(btn);
            }
        }

        // 選んだ日時が、もう一方の日時と前後しないかを調べる。問題なければ空文字。
        //  - エントリー期間・成績照会期間: 終了は開始より後
        //  - キャンセル繰り上げ期限: エントリーの開始より後
        function validatePeriodOrder(scope, target, val) {
            const at = (id) => document.getElementById(id)?.value || '';
            const later = (a, b) => new Date(a).getTime() > new Date(b).getTime();
            if (scope === 'waitlist') {
                const start = at('entry-period-start');
                if (start && !later(val, start)) return 'キャンセル繰り上げの期限は、エントリーの開始日時より後にしてください。';
                return '';
            }
            const prefix = scope === 'disclosure' ? 'disclosure' : 'entry';
            const label = scope === 'disclosure' ? '照会' : 'エントリー';
            const start = target === 'start' ? val : at(`${prefix}-period-start`);
            const end = target === 'end' ? val : at(`${prefix}-period-end`);
            if (start && end && !later(end, start)) return `${label}の終了日時は、開始日時より後にしてください。`;
            return '';
        }

        function dtConfirm() {
            const selectedTime = readDtTimeInput();
            dtHour = selectedTime.hour;
            dtMin = selectedTime.minute;
            const d = new Date(dtYear, dtMonth, dtDay, dtHour, dtMin);
            // Format as datetime-local value
            const pad = n => String(n).padStart(2, '0');
            const val = `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

            // 終了は開始より後にする(ピッカーは開いたままにして、選び直せるようにする)
            const orderError = validatePeriodOrder(dtScope, dtTarget, val);
            if (orderError) {
                showAdminToast(orderError);
                return;
            }

            const prefix = getPeriodPrefix();
            document.getElementById(`${prefix}-period-${dtTarget}`).value = val;
            document.getElementById(getDtDisplayId(dtScope, dtTarget)).textContent = formatDtDisplay(val);
            closeDatePicker();
            if (dtScope === 'disclosure') {
                saveDisclosurePeriod();
            } else if (dtScope === 'waitlist') {
                updateWaitlistPromotionDeadlineDisplay();
                saveEntryPeriod();
            } else {
                saveEntryPeriod();
                updateEntryOpenStatus();
            }
        }

        function dtClear() {
            const prefix = getPeriodPrefix();
            document.getElementById(`${prefix}-period-${dtTarget}`).value = '';
            document.getElementById(getDtDisplayId(dtScope, dtTarget)).textContent = '未設定';
            closeDatePicker();
            if (dtScope === 'disclosure') {
                saveDisclosurePeriod();
            } else if (dtScope === 'waitlist') {
                updateWaitlistPromotionDeadlineDisplay();
                saveEntryPeriod();
            } else {
                saveEntryPeriod();
                updateEntryOpenStatus();
            }
        }

        window.bindDatePickerControls = function bindDatePickerControls() {
            document.querySelectorAll('[data-dt-target]').forEach((el) => {
                if (el.dataset.dtBound === 'true') return;
                el.dataset.dtBound = 'true';
                el.addEventListener('click', () => {
                    if (el.dataset.dtScope) {
                        openDatePicker(el.dataset.dtScope, el.dataset.dtTarget);
                    } else {
                        openDatePicker(el.dataset.dtTarget);
                    }
                });
            });

            document.querySelectorAll('[data-dt-nav]').forEach((el) => {
                if (el.dataset.dtBound === 'true') return;
                el.dataset.dtBound = 'true';
                el.addEventListener('click', () => dtNavMonth(Number(el.dataset.dtNav || 0)));
            });

            const closeControl = document.querySelector('[data-dt-close]');
            if (closeControl && closeControl.dataset.dtBound !== 'true') {
                closeControl.dataset.dtBound = 'true';
                closeControl.addEventListener('click', closeDatePicker);
            }

            const clearControl = document.querySelector('[data-dt-clear]');
            if (clearControl && clearControl.dataset.dtBound !== 'true') {
                clearControl.dataset.dtBound = 'true';
                clearControl.addEventListener('click', dtClear);
            }

            const confirmControl = document.querySelector('[data-dt-confirm]');
            if (confirmControl && confirmControl.dataset.dtBound !== 'true') {
                confirmControl.dataset.dtBound = 'true';
                confirmControl.addEventListener('click', dtConfirm);
            }

            const timeInput = document.getElementById('dt-picker-time-input');
            if (timeInput && timeInput.dataset.dtBound !== 'true') {
                timeInput.dataset.dtBound = 'true';
                timeInput.addEventListener('focus', () => {
                    timeInput.dataset.timeFresh = 'true';
                    timeInput.select();
                });
                timeInput.addEventListener('keydown', (event) => handleDtTimeKeydown(event));
                timeInput.addEventListener('paste', (event) => handleDtTimePaste(event));
            }

            const picker = document.getElementById('dt-picker');
            if (picker && picker.dataset.dtKeyboardBound !== 'true') {
                picker.dataset.dtKeyboardBound = 'true';
                picker.addEventListener('keydown', (event) => {
                    if (event.key === 'Escape') {
                        event.preventDefault();
                        closeDatePicker();
                        return;
                    }
                    if (typeof trapFocusWithin === 'function') trapFocusWithin(event, picker);
                });
            }

            if (document.body.dataset.dtOutsideBound !== 'true') {
                document.body.dataset.dtOutsideBound = 'true';
                document.addEventListener('pointerdown', (event) => {
                    const picker = document.getElementById('dt-picker');
                    if (!picker || picker.hidden) return;
                    const target = event.target;
                    if (picker.contains(target) || target.closest?.('[data-dt-target]')) return;
                    closeDatePicker();
                });
            }

            if (document.body.dataset.dtResizeBound !== 'true') {
                document.body.dataset.dtResizeBound = 'true';
                window.addEventListener('resize', () => {
                    const currentPicker = document.getElementById('dt-picker');
                    if (!currentPicker || currentPicker.hidden || !dtTarget) return;
                    // ASVS 3.4.3: positioning is class-based; no CSP-blocked inline styles are created.
                    placeDatePicker(currentPicker, dtScope, dtTarget);
                    currentPicker.dataset.place = currentPicker.classList.contains('place-above') ? 'above' : 'below';
                });
            }
        };

        // エントリーの公開項目の変更履歴(運営の修正・参加者の編集)。一覧の「元：…」と、編集ダイアログの履歴に使う。
        // 読めなくても(古い DB など)、一覧はこれまでどおり出す。
        let entryProfileHistory = new Map();
        const adminEntryRowRefs = new Map();   // entryId → { row, pii }(1行だけ描き直すため)
        let adminPiiStates = new Map();        // entryId → 鍵の番号と氏名の入れ直しの状態(所有者・管理者だけ読める)

        async function loadAdminPiiStates() {
            try {
                const states = await CIQSupabaseAPI.listEntryPiiStates(projectId);
                adminPiiStates = new Map(states.map(st => [st.entry_id, st]));
                return states;
            } catch (e) {
                console.warn('氏名の再入力の状態をスキップ:', e);
                adminPiiStates = new Map();
                return [];
            }
        }

        function updateNameReentryCount(states, entries) {
            const node = document.getElementById('name-reentry-count');
            if (!node) return;
            const counts = CIQEmailRestore.summarizeNameReentry(states, entries);
            node.hidden = counts.waiting + counts.done === 0;
            node.textContent = `氏名の再入力は、済んだ人が${counts.done}人、まだの人が${counts.waiting}人です。キャンセル済みの人は数えていません。`;
        }

        async function loadEntryProfileHistory() {
            try {
                const rows = await CIQSupabaseAPI.listEntryProfileHistory(projectId);
                entryProfileHistory = CIQEntryProfileHistory.summarize(rows);
            } catch (e) {
                console.warn('エントリーの変更履歴を読み込めませんでした:', e);
                entryProfileHistory = new Map();
            }
        }

        async function loadAdminEntries() {
            const tbody = document.getElementById('admin-entries-tbody');
            setTableMessage(tbody, 9, '読み込み中…');
            bindAdminEntryRowEditing(tbody);

            try {
                const [entries, , piiStates] = await Promise.all([
                    getCachedAdminEntries() || CIQSupabaseAPI.listEntriesForAdmin(projectId),
                    loadEntryProfileHistory(),
                    loadAdminPiiStates(),
                ]);
                updateNameReentryCount(piiStates, entries);
                refreshNameReentryMailSection(piiStates, entries);
                adminEntryRowRefs.clear();
                window._entriesRaw = Object.fromEntries(entries.map(e => [e.id, normalizeSupabaseEntry(e)]));
                entryNumbers = entries.map(e => e.entry_number || e.entryNumber).sort((a, b) => a - b);
                if (!entries.length) {
                    setTableMessage(tbody, 9, '名簿データがありません。');
                    window.setAdminEntriesCount?.(0);
                    return;
                }
                tbody.textContent = '';
                window.setAdminEntriesCount?.(entries.length);
                updatePromotionRetrySection(entries);
                const privateKeyText = projectKeyStore.get();
                let privJwk = null;
                if (privateKeyText) {
                    try {
                        privJwk = JSON.parse(privateKeyText);
                    } catch (e) {
                        console.warn('復号鍵の読み込みをスキップ:', e);
                    }
                }
                const fragment = document.createDocumentFragment();
                const rowsToHydrate = [];
                for (const v of entries) {
                    const tr = document.createElement('tr');
                    if (v.status === 'canceled') tr.classList.add('member-row-canceled');
                    if (v.status === 'waitlist') tr.classList.add('member-row-waitlist');
                    appendAdminEntryRow(tr, v, null);
                    adminEntryRowRefs.set(v.id, { row: tr, pii: null });
                    if (v.encrypted_pii) rowsToHydrate.push({ row: tr, entry: v });
                    fragment.appendChild(tr);
                    if (fragment.childNodes.length >= 20) {
                        tbody.appendChild(fragment);
                        await yieldToBrowser();
                    }
                }
                tbody.appendChild(fragment);
                if (privJwk) {
                    hydrateAdminEntryPII(rowsToHydrate, privJwk);
                } else if (window._adminPrivateKeyReadyPromise) {
                    window._adminPrivateKeyReadyPromise.then(() => {
                        const readyKeyText = projectKeyStore.get();
                        if (!readyKeyText) return null;
                        return JSON.parse(readyKeyText);
                    }).then((readyKey) => {
                        hydrateAdminEntryPII(rowsToHydrate, readyKey);
                    }).catch(e => console.warn('復号鍵の後追い読み込みをスキップ:', e));
                }
            } catch (e) {
                setTableMessage(tbody, 9, `参加者一覧を読み込めませんでした。ページを再読み込みしてください。（詳細：${errorDetail(e)}）`, 'td-loading-error');
            }
        }

        // 状態のバッジは、文字と色だけ(アイコンは付けない。問題アナリティクスなど、ほかのバッジと同じ)。
        function createBadge(className, title, styles = {}, label = title) {
            const badge = document.createElement('span');
            badge.className = className;
            badge.title = title;
            Object.assign(badge.style, styles);
            badge.textContent = label;
            return badge;
        }

        function appendAdminEntryCell(row, content) {
            const td = document.createElement('td');
            if (content instanceof Node) {
                td.appendChild(content);
            } else {
                td.textContent = content;
            }
            row.appendChild(td);
            return td;
        }

        function appendStackedText(container, primary, secondary, emptyText = '-') {
            container.appendChild(document.createTextNode(primary || emptyText));
            if (!secondary) return;
            container.appendChild(document.createElement('br'));
            const sub = document.createElement('span');
            sub.className = 'text-muted-sm';
            sub.textContent = secondary;
            container.appendChild(sub);
        }

        function appendAdminEntryRow(row, entry, pii = null) {
            appendAdminEntryCell(row, padNum(entry.entry_number) || '-');

            const nameInfo = document.createDocumentFragment();
            const fullName = [pii?.familyName, pii?.firstName].filter(Boolean).join(' ');
            const fullKana = [pii?.familyNameKana, pii?.firstNameKana].filter(Boolean).join(' ');
            const encryptedStatus = entry.encrypted_pii && !pii
                ? (projectKeyStore.get() ? '復号不可' : '復号鍵なし')
                : '';
            appendStackedText(nameInfo, fullName, fullKana || encryptedStatus);
            appendAdminEntryCell(row, nameInfo);

            // 氏名の再入力(大会の鍵を作り直した大会)。済んだ人・まだの人をバッジで出す
            const reentryTd = appendAdminEntryCell(row, document.createDocumentFragment());
            reentryTd.classList.add('cell-status');
            const reentry = CIQEmailRestore.nameReentryStatus(adminPiiStates.get(entry.id), entry.status);
            if (reentry === 'waiting') reentryTd.appendChild(createBadge('badge warning', '再入力待ち'));
            else if (reentry === 'done') reentryTd.appendChild(createBadge('badge success', '再入力済み'));

            // 公開項目(エントリーネーム・所属・学年)は、運営が直した今の値(entries の列)を出す。
            // 暗号化した個人情報の中の値は、参加者が最後に送った入力なので、運営の修正が入っていない。
            const history = entryProfileHistory.get(entry.id);
            for (const [column, piiKey] of [['entry_name', 'entryName'], ['affiliation', 'affiliation'], ['grade', 'grade']]) {
                const value = entry[column] ?? pii?.[piiKey] ?? '';
                const cell = document.createDocumentFragment();
                appendStackedText(cell, value, CIQEntryProfileHistory.originalNote(history, column, value), '');
                appendAdminEntryCell(row, cell);
            }

            const emailInfo = document.createDocumentFragment();
            appendStackedText(emailInfo, pii?.email || '', pii?.email ? '' : encryptedStatus);
            appendAdminEntryCell(row, emailInfo);

            const inquiry = pii?.inquiry || entry.inquiry || '';
            appendAdminEntryCell(row, inquiry || '-');

            const statusTd = appendAdminEntryCell(row, document.createDocumentFragment());
            statusTd.classList.add('cell-status');
            if (entry.status === 'canceled') {
                statusTd.appendChild(createBadge('badge danger', 'キャンセル'));
            } else if (entry.status === 'waitlist') {
                statusTd.appendChild(createBadge('badge warning', 'キャンセル待ち'));
            } else if (entry.checked_in) {
                // 遅刻の連絡をした人も、来て受付を済ませたら「受付済み」にする
                statusTd.appendChild(createBadge('badge success', '受付済み'));
            } else if (entry.status === 'late') {
                statusTd.appendChild(createBadge('badge warning', '遅刻'));
            } else {
                statusTd.appendChild(createBadge('badge muted', '未受付'));
            }

            // 行そのものを押すと、編集ダイアログを開く(操作のための列は作らない)。キーボードでは Tab で行を選び、Enter / Space
            row.classList.add('entry-row-editable');
            row.tabIndex = 0;
            row.dataset.entryId = entry.id;
            row.setAttribute('aria-label', `受付番号 ${padNum(entry.entry_number)} のエントリー内容を編集`);
        }

        // 一覧の行の操作は、表に 1 回だけ付ける(行を描き直しても、付け直さなくてよい)
        function bindAdminEntryRowEditing(tbody) {
            if (!tbody || tbody.dataset.editBound === 'true') return;
            tbody.dataset.editBound = 'true';
            tbody.addEventListener('click', (event) => {
                const row = event.target.closest?.('tr.entry-row-editable');
                if (!row) return;
                // メールアドレスなどを選んでコピーしているときは、開かない
                if (String(window.getSelection?.() || '').length > 0) return;
                openEntryEditModal(row.dataset.entryId);
            });
            tbody.addEventListener('keydown', (event) => {
                const row = event.target.closest?.('tr.entry-row-editable');
                if (!row || event.target !== row) return;
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                openEntryEditModal(row.dataset.entryId);
            });
        }

        async function hydrateAdminEntryPII(rows, privJwk) {
            if (!privJwk || !rows.length) return;
            for (const { row, entry } of rows) {
                if (!entry.encrypted_pii) continue;
                try {
                    const pii = JSON.parse(await AppCrypto.decryptRSA(entry.encrypted_pii, privJwk));
                    row.textContent = '';
                    appendAdminEntryRow(row, entry, pii);
                    const ref = adminEntryRowRefs.get(entry.id);
                    if (ref?.row === row) ref.pii = pii;
                } catch (e) {
                    console.warn('PII復号をスキップ:', e);
                }
                await yieldToBrowser();
            }
            requestPromotionNotices(rows.map(({ entry }) => entry));
        }

        // ============================
        // エントリー内容の編集(公開項目の4つ)
        // ============================
        // 直した値は entries の列に入り、公開の一覧・受付・マイページ・成績照会に、そのまま出る。
        // 元の入力と変更の履歴は、DB が entry_profile_history に必ず残す(書き換え・削除はできない)。

        let entryEditTargetId = null;
        let entryEditReturnFocus = null;
        let entryEditWasScrollLocked = false;
        let entryEditSubmitting = false;

        function getEntryEditModal() {
            return document.getElementById('entry-edit-modal');
        }

        function setEntryEditStatus(message, type = '') {
            const el = document.getElementById('entry-edit-status');
            if (!el) return;
            if (message) setPageMessage(el, message, type || 'info');
            else clearPageMessage(el);
        }

        function setEntryEditSubmitting(isSubmitting) {
            entryEditSubmitting = Boolean(isSubmitting);
            const submit = document.getElementById('entry-edit-submit');
            if (!submit) return;
            submit.disabled = entryEditSubmitting;
            submit.textContent = '';
            submit.append(createIcon(entryEditSubmitting ? 'spinner' : 'check'), document.createTextNode(entryEditSubmitting ? ' 保存中…' : ' 保存する'));
        }

        // 学年が選択肢にない昔の値のときは、その値も選べるようにしておく(変えないまま保存できるように)
        function setEntryEditGrade(value) {
            const select = document.getElementById('entry-edit-grade');
            if (!select) return;
            select.querySelectorAll('option[data-legacy]').forEach(option => option.remove());
            if (value && !CIQEntryProfileHistory.GRADES.includes(value)) {
                const option = document.createElement('option');
                option.value = value;
                option.textContent = value;
                option.dataset.legacy = 'true';
                select.prepend(option);
            }
            select.value = value || '';
            // 見た目を作り直している選択部品(ui.js)に、値が変わったことを伝える
            select.dispatchEvent(new Event('change'));
        }

        function setEntryEditField(field, value) {
            if (field.key === 'grade') setEntryEditGrade(value);
            else document.getElementById(`entry-edit-${field.key}`).value = value || '';
        }

        // 各項目の下に「元の入力：…」と「元に戻す」を出す(今の値が元の入力と違うときだけ)
        function renderEntryEditOriginals(entry, history) {
            for (const field of CIQEntryProfileHistory.FIELDS) {
                const box = document.getElementById(`entry-edit-${field.key}-original`);
                if (!box) continue;
                box.textContent = '';
                const info = history?.[field.column];
                const original = info ? (info.original ?? '') : null;
                if (info === undefined || String(original).trim() === String(entry[field.column] ?? '').trim()) {
                    box.hidden = true;
                    continue;
                }
                const label = document.createElement('span');
                label.textContent = `元の入力：${original || '（空欄）'}`;
                const restore = document.createElement('button');
                restore.type = 'button';
                restore.className = 'btn ghost entry-edit-restore';
                restore.append(createIcon('rotate-left'), document.createTextNode(' 元に戻す'));
                restore.addEventListener('click', () => {
                    setEntryEditField(field, original);
                    document.getElementById(`entry-edit-${field.key}`)?.focus();
                });
                box.append(label, restore);
                box.hidden = false;
            }
        }

        function renderEntryEditHistory(history) {
            const list = document.getElementById('entry-edit-history-list');
            const empty = document.getElementById('entry-edit-history-empty');
            if (!list) return;
            list.textContent = '';
            const rows = Object.values(history || {}).flatMap(info => info.changes)
                .sort((a, b) => Number(b.id) - Number(a.id));
            for (const row of rows) {
                const change = CIQEntryProfileHistory.describeChange(row);
                const li = document.createElement('li');
                const meta = document.createElement('div');
                meta.className = 'entry-edit-history-meta';
                meta.textContent = `${change.time}　${change.actor}　${change.label}`;
                const diff = document.createElement('div');
                diff.className = 'entry-edit-history-diff';
                const from = document.createElement('span');
                from.className = 'entry-edit-history-from';
                from.textContent = change.from;
                const to = document.createElement('span');
                to.textContent = change.to;
                diff.append(from, document.createTextNode(' → '), to);
                li.append(meta, diff);
                list.appendChild(li);
            }
            list.hidden = rows.length === 0;
            if (empty) empty.hidden = rows.length > 0;
        }

        function openEntryEditModal(entryId) {
            const modal = getEntryEditModal();
            const entry = window._entriesRaw?.[entryId];
            if (!modal || !entry) return;
            entryEditTargetId = entryId;
            entryEditReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            entryEditWasScrollLocked = document.body.classList.contains('body-scroll-locked');

            const pii = adminEntryRowRefs.get(entryId)?.pii;
            const fullName = [pii?.familyName, pii?.firstName].filter(Boolean).join(' ');
            document.getElementById('entry-edit-target').textContent =
                [`受付番号 ${padNum(entry.entry_number)}`, fullName].filter(Boolean).join('　');
            for (const field of CIQEntryProfileHistory.FIELDS) setEntryEditField(field, entry[field.column]);
            const history = entryProfileHistory.get(entryId);
            renderEntryEditOriginals(entry, history);
            renderEntryEditHistory(history);
            setEntryEditStatus('');
            setEntryEditSubmitting(false);

            modal.hidden = false;
            document.body.classList.add('body-scroll-locked');
            modal.addEventListener('keydown', handleEntryEditModalKeydown);
            if (modal.dataset.backdropBound !== 'true') {
                modal.dataset.backdropBound = 'true';
                modal.addEventListener('click', (event) => {
                    if (event.target === modal) closeEntryEditModal();
                });
            }
            requestAnimationFrame(() => modal.classList.add('visible'));
            document.getElementById('entry-edit-affiliation')?.focus();
        }

        function handleEntryEditModalKeydown(event) {
            const dialog = getEntryEditModal()?.querySelector('[role="dialog"]');
            if (!dialog) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                closeEntryEditModal();
                return;
            }
            if (typeof trapFocusWithin === 'function') trapFocusWithin(event, dialog);
        }

        function closeEntryEditModal() {
            const modal = getEntryEditModal();
            if (!modal || entryEditSubmitting) return;
            modal.removeEventListener('keydown', handleEntryEditModalKeydown);
            modal.classList.remove('visible');
            entryEditTargetId = null;
            setTimeout(() => {
                modal.hidden = true;
                if (!entryEditWasScrollLocked) document.body.classList.remove('body-scroll-locked');
                if (entryEditReturnFocus?.isConnected) entryEditReturnFocus.focus();
                entryEditReturnFocus = null;
            }, 160);
        }

        function readEntryEditForm() {
            const values = {};
            for (const field of CIQEntryProfileHistory.FIELDS) {
                values[field.key] = document.getElementById(`entry-edit-${field.key}`)?.value?.trim() || '';
            }
            return values;
        }

        async function submitEntryEditForm(event) {
            event?.preventDefault();
            const entry = window._entriesRaw?.[entryEditTargetId];
            if (!entry || entryEditSubmitting) return;
            const values = readEntryEditForm();
            const message = CIQEntryProfileHistory.validate(values, entry.grade);
            if (message) {
                setEntryEditStatus(message, 'error');
                return;
            }
            if (!CIQEntryProfileHistory.changedFields(values, entry).length) {
                closeEntryEditModal();
                return;
            }

            setEntryEditSubmitting(true);
            setEntryEditStatus('保存しています…', 'info');
            try {
                const updated = await CIQSupabaseAPI.adminUpdateEntryProfile(entry.id, values);
                Object.assign(entry, {
                    entry_name: updated.entry_name,
                    entryName: updated.entry_name,
                    affiliation: updated.affiliation,
                    grade: updated.grade,
                    message: updated.message,
                });
                // 集計の名簿(admin_stats.js)は、この入れ物が同じなら作り直さない。新しい入れ物にして、直した値を使わせる
                window._entriesRaw = { ...window._entriesRaw };
                await loadEntryProfileHistory();
                const ref = adminEntryRowRefs.get(entry.id);
                if (ref?.row?.isConnected) {
                    ref.row.textContent = '';
                    appendAdminEntryRow(ref.row, entry, ref.pii);
                }
                setEntryEditSubmitting(false);
                closeEntryEditModal();
                showAdminToast('エントリー内容を更新しました。', 'success');
            } catch (e) {
                setEntryEditSubmitting(false);
                setEntryEditStatus(describeError(e, 'エントリー内容を更新できませんでした。'), 'error');
            }
        }

        // 繰り上げ通知を送れなかった人(今もエントリー済み・遅刻)。一覧を読むたびに、送り直しの案内を出し直す
        function updatePromotionRetrySection(entries) {
            const section = document.getElementById('promotion-retry');
            if (!section) return;
            const failed = entries
                .filter(entry => entry.waitlist_promotion_notice === 'failed' && ['registered', 'late'].includes(entry.status))
                .sort((a, b) => (a.entry_number || 0) - (b.entry_number || 0));
            section.hidden = failed.length === 0;
            const list = document.getElementById('promotion-retry-list');
            if (list) list.textContent = `送れなかった人は${failed.length}人です。` + failed.map(entry => `${padNum(entry.entry_number)} ${entry.entry_name || ''}`.trim()).join('、');
        }

        async function retryPromotionNotices() {
            if (!(await showConfirm('送れなかった繰り上げ通知を、送り直しますか？', '送り直す'))) return;
            const btn = document.querySelector('[data-action="retry-promotion-notices"]');
            if (btn) btn.disabled = true;
            try {
                const count = await CIQSupabaseAPI.retryPromotionNotices(projectId);
                if (!count) {
                    showAdminToast('送り直す繰り上げ通知はありませんでした。', 'info');
                } else {
                    const result = await CIQSupabaseAPI.processPromotionNotices(projectId);
                    const sent = result?.sent || 0;
                    const failed = result?.failed || 0;
                    showAdminToast(
                        failed ? `繰り上げ通知を${sent}件送りました。${failed}件は送れませんでした。` : `繰り上げ通知を${sent}件送りました。`,
                        failed ? 'error' : 'success',
                    );
                }
                loadAdminEntries();
            } catch (e) {
                showAdminToast(describeError(e, '繰り上げ通知を送り直せませんでした。'), 'error');
            } finally {
                if (btn) btn.disabled = false;
            }
        }

        // ---------- 氏名の再入力のお願いのメール ----------
        // まだ入れ直していない人がいるときだけ、サーバーに「まだ送っていない人数」を聞いて、案内を出す。
        async function refreshNameReentryMailSection(states, entries) {
            const section = document.getElementById('name-reentry-mail');
            if (!section) return;
            const counts = CIQEmailRestore.summarizeNameReentry(states, entries);
            if (!counts.waiting) { section.hidden = true; return; }
            try {
                const preview = await CIQSupabaseAPI.sendNameReentryRequests(projectId, { dryRun: true });
                const pending = Number(preview?.pending) || 0;
                section.hidden = pending === 0;
                const count = document.getElementById('name-reentry-mail-count');
                if (count) count.textContent = `まだ送っていない人は${pending}人です。`;
            } catch (e) {
                console.warn('氏名の再入力のお願いのメールの案内をスキップ:', e);
                section.hidden = true;
            }
        }

        async function sendNameReentryRequests() {
            const msg = document.getElementById('name-reentry-mail-msg');
            const show = (text, type) => setPageMessage(msg, text, type);
            const btn = document.querySelector('[data-action="send-name-reentry-requests"]');
            try {
                const preview = await CIQSupabaseAPI.sendNameReentryRequests(projectId, { dryRun: true });
                const pending = Number(preview?.pending) || 0;
                if (!pending) { show('送る人はいません。', 'info'); return; }
                if (!(await showConfirm(`まだ氏名とフリガナを入れ直していない${pending}人に、お願いのメールを送ります。よろしいですか？`, '送る'))) return;
                if (btn) btn.disabled = true;
                let sent = 0;
                let failed = 0;
                let after = null;
                for (let round = 0; round < 50; round += 1) {
                    show(`送っています… ${sent + failed} / ${pending}`, 'info');
                    const result = await CIQSupabaseAPI.sendNameReentryRequests(projectId, { afterEntryNumber: after });
                    sent += Number(result?.sent) || 0;
                    failed += Number(result?.failed) || 0;
                    if (result?.lastEntryNumber === null || result?.lastEntryNumber === undefined) break;
                    after = result.lastEntryNumber;
                    if (!result.remaining) break;
                }
                show(failed
                    ? `${sent}人に送りました。${failed}人には送れませんでした。もう一度押すと、送れなかった人にだけ送ります。`
                    : `${sent}人に送りました。`, failed ? 'error' : 'success');
                loadAdminEntries();
            } catch (e) {
                show(describeError(e, 'お願いのメールを送れませんでした。'), 'error');
            } finally {
                if (btn) btn.disabled = false;
            }
        }

        // 繰り上げ通知は、サーバーが宛先を復号して自動で送る。ここでは「送信待ち」があるときに、取りこぼしを拾うよう依頼するだけ。
        async function requestPromotionNotices(entries) {
            if (!entries.some(entry => entry.waitlist_promotion_notice === 'pending')) return;
            try {
                const result = await CIQSupabaseAPI.processPromotionNotices(projectId);
                if (result?.sent > 0) showAdminToast(`繰り上げ通知を${result.sent}件送信しました。`, 'success');
            } catch (e) {
                console.warn('繰り上げ通知の依頼に失敗:', e);
            }
        }

        async function exportEntriesCSV() {
            const entriesData = window._entriesRaw || Object.fromEntries((await CIQSupabaseAPI.listEntriesForAdmin(projectId)).map(e => [e.id, normalizeSupabaseEntry(e)]));
            if (!entriesData) return;
            const rows = [['受付番号', '姓', '名', 'セイ', 'メイ', 'メールアドレス', '所属機関', '学年', 'エントリーネーム', '意気込み', '連絡事項', '状態', 'UUID']];
            
            const children = Object.values(entriesData).sort((a, b) => (a.entryNumber || 0) - (b.entryNumber || 0));
            
            for (const v of children) {
                let pii = v;
                if (v.encryptedPII) {
                    try {
                        const privJwk = JSON.parse(projectKeyStore.get());
                        const jsonStr = await AppCrypto.decryptRSA(v.encryptedPII, privJwk);
                        pii = JSON.parse(jsonStr);
                    } catch(e) { console.error("Decryption failed", e); }
                }
                
                const stat = v.status === 'canceled' ? 'canceled' : v.status === 'waitlist' ? 'waitlist' : v.checkedIn ? 'checkedIn' : 'registered';
                rows.push([
                    v.entryNumber, csvCell(pii.familyName), csvCell(pii.firstName), csvCell(pii.familyNameKana), csvCell(pii.firstNameKana),
                    // 公開項目は、運営が直した今の値(列)。列が空のときだけ、暗号化した入力の値
                    csvCell(pii.email), csvCell(v.affiliation ?? pii.affiliation), csvCell(v.grade ?? pii.grade),
                    csvCell(v.entry_name ?? pii.entryName), csvCell(v.message ?? pii.message),
                    csvCell(pii.inquiry), stat, csvCell(v.uuid || v.id)
                ]);
            }
            const csv = rows.map(r => r.join(',')).join('\n');
            const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
            const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
            a.download = 'entries.csv'; a.click();
        }

        async function clearAnswersAndScoring() {
            if (!(await showConfirm(
                '読み込んだ答案と、採点（採点の枠・各採点者の判定・確定結果・履歴）を、すべて消しますか？\n\n' +
                'エントリーと模範解答は残ります。この操作は取り消せません。\n' +
                '消したあとは、問題数などを変えて、答案を読み込み直せます。',
                '答案と採点を消す',
                { requireText: projectId }
            ))) return;
            try {
                showAdminToast('答案と採点を消しています…', 'info', 10000);
                await CIQSupabaseAPI.clearAnswersAndScoring(projectId);
                showAdminToast('答案と採点を消しました。ページを再読み込みします。', 'success', 3000);
                setTimeout(() => { location.reload(); }, 2000);
            } catch (e) {
                console.error('答案と採点を消せませんでした:', e);
                showAdminToast('答案と採点を消せませんでした。（詳細：' + errorDetail(e) + '）', 'error');
            }
        }

        async function resetProject() {
            if (!(await showConfirm(
                'この大会のエントリー、答案、模範解答、採点結果を、すべてリセットしますか？\n\n' +
                'この操作は取り消せません。\n' +
                '大会の設定（大会名・期間・参加規約・メンバー・招待リンク・暗号鍵など）は維持されます。',
                'リセットする'
            ))) return;

            // 2段階確認
            if (!(await showConfirm(
                `大会「${projectId}」を本当にリセットしますか？\nすべてのエントリー・答案・模範解答・採点結果が失われます。`,
                'リセットを確定',
                { requireText: projectId }
            ))) return;

            try {
                showAdminToast('大会をリセットしています…', 'info', 10000);

                await CIQSupabaseAPI.resetProjectData(projectId);
                showAdminToast('大会をリセットしました。ページを再読み込みします。', 'success', 3000);
                setTimeout(() => { location.reload(); }, 2000);
            } catch (e) {
                console.error('リセットエラー:', e);
                showAdminToast('リセットできませんでした。（詳細：' + errorDetail(e) + '）', 'error');
            }
        }

        async function deleteProject() {
            if (!(await showConfirm(
                'この大会を削除しますか？\n\n' +
                '大会の設定、メンバー、エントリー、答案（画像も）、模範解答、採点結果、タブのアイコンが、すべて消えます。\n' +
                '消した大会は元に戻せません。必要なデータは、先に書き出してください。',
                '削除する'
            ))) return;

            if (!(await showConfirm(
                `大会「${projectId}」を本当に削除しますか？\nこの大会のURLは使えなくなります。`,
                '削除を確定',
                { requireText: projectId }
            ))) return;

            try {
                showAdminToast('大会を削除しています…', 'info', 10000);
                await CIQSupabaseAPI.deleteProject(projectId);
                session.clear();
                showAdminToast('大会を削除しました。', 'success', 3000);
                setTimeout(() => { location.href = 'index.html'; }, 2000);
            } catch (e) {
                console.error('大会の削除エラー:', e);
                showAdminToast('大会を削除できませんでした。（詳細：' + errorDetail(e) + '）', 'error');
            }
        }

        document.getElementById('admin-entry-form')?.addEventListener('submit', submitAdminEntryForm);
        document.getElementById('entry-edit-form')?.addEventListener('submit', submitEntryEditForm);
        document.getElementById('admin-entry-email')?.addEventListener('change', (event) => {
            event.target.value = normalizeEmailInput(event.target.value);
        });

        init();
