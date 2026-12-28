
        // showAdminToast は shared.js の showToast に委譲
        function showAdminToast(msg, type = 'error', duration) {
            showToast(msg, type, duration);
        }
        // showConfirm は shared.js で定義済み

        // ============================
        // 共通初期化
        // ============================
        const auth = requireAuth({ requireAdmin: true });
        if (!auth) throw new Error('auth');
        // 運営画面では、通知(トースト)を通知センターに控える
        window.CIQ_NOTIFICATION_CENTER = true;
        const { projectId } = auth;
        let adminScanCount = null;

        function adminIcon(className) {
            const icon = createIcon(className);
            return icon;
        }

        function setIconOnlyButton(btn, iconClass) {
            if (!btn) return;
            btn.textContent = '';
            btn.appendChild(adminIcon(iconClass));
        }

        const adminScriptLoads = {};
        function loadAdminScriptOnce(src, integrity) {
            if (adminScriptLoads[src]) return adminScriptLoads[src];
            adminScriptLoads[src] = new Promise((resolve, reject) => {
                const existing = document.querySelector(`script[src="${src}"]`);
                if (existing) {
                    existing.addEventListener('load', resolve, { once: true });
                    existing.addEventListener('error', reject, { once: true });
                    if (existing.dataset.loaded === 'true') resolve();
                    return;
                }
                const script = document.createElement('script');
                script.src = src;
                script.defer = true;
                // 外部CDNからの動的読込には SRI + crossorigin を付与して改ざんを遮断する。
                if (integrity) {
                    script.integrity = integrity;
                    script.crossOrigin = 'anonymous';
                }
                script.onload = () => {
                    script.dataset.loaded = 'true';
                    resolve();
                };
                script.onerror = () => reject(new Error(`${src} を読み込めませんでした`));
                document.head.appendChild(script);
            });
            return adminScriptLoads[src];
        }

        async function ensureJsPdfLoaded() {
            if (!window.jspdf) await loadAdminScriptOnce('https://unpkg.com/jspdf@2.5.2/dist/jspdf.umd.min.js', 'sha384-en/ztfPSRkGfME4KIm05joYXynqzUgbsG5nMrj/xEFAHXkeZfO3yMK8QQ+mP7p1/');
        }

        async function ensureAdminPrepLoaded() {
            if (!window.pdfjsLib) await loadAdminScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js', 'sha384-/1qUCSGwTur9vjf/z9lmu/eCUYbpOTgSjmpbMQZ1/CtX2v/WcAIKqRv+U1DUCG6e');
            await ensureJsPdfLoaded();
            if (!window.CV) await loadAdminScriptOnce('js/cv.js');
            if (!window.AR) await loadAdminScriptOnce('js/aruco.js');
            if (!window.CIQScanReading) await loadAdminScriptOnce('js/scan_reading.js?v=3');
            if (typeof window.generatePDF !== 'function' || typeof window.loadAnswers !== 'function') {
                await loadAdminScriptOnce('js/admin_prep.js?v=42');
            }
        }

        async function runAdminPrepAction(actionName) {
            await ensureAdminPrepLoaded();
            const fn = window[actionName];
            if (typeof fn !== 'function') throw new Error(`${actionName} が読み込まれていません`);
            return fn();
        }

        async function runGradedPdfExport() {
            if (!(await assertAllQuestionsConfirmed())) return;
            await ensureJsPdfLoaded();
            return exportGradedPDF();
        }

        const menuName = document.getElementById('menu-scorer-name');
        if (menuName) menuName.textContent = auth.scorerName;

        function openProjectPage(page) {
            window.open(`${page}?pid=${encodeURIComponent(projectId)}`, '_blank');
        }

        function openLinkById(linkId) {
            const href = document.getElementById(linkId)?.href;
            if (href) window.open(href, '_blank');
        }

        function setupAdminEventHandlers() {
            document.body.classList.remove('body-scroll-locked');
            document.getElementById('menu-backdrop')?.classList.remove('active');
            document.getElementById('menu-panel')?.classList.remove('active');
            document.querySelectorAll('[data-toggle-menu]').forEach((el) => {
                el.addEventListener('click', toggleMenu);
            });
            document.querySelectorAll('[data-nav-target]').forEach((el) => {
                el.addEventListener('click', () => {
                    location.href = el.dataset.navTarget;
                });
            });
            document.querySelectorAll('[data-open-page]').forEach((el) => {
                el.addEventListener('click', () => openProjectPage(el.dataset.openPage));
            });
            document.querySelectorAll('[data-open-static]').forEach((el) => {
                el.addEventListener('click', () => window.open(el.dataset.openStatic, '_blank'));
            });
            document.querySelectorAll('[data-open-link]').forEach((el) => {
                el.addEventListener('click', () => openLinkById(el.dataset.openLink));
            });
            document.querySelectorAll('[data-copy-link]').forEach((el) => {
                el.addEventListener('click', () => copyUrl(el.dataset.copyLink, el));
            });
            document.querySelectorAll('[data-tab-target]').forEach((el) => {
                el.addEventListener('click', () => switchTab(el.dataset.tabTarget));
            });
            window.bindDatePickerControls?.();
            document.querySelectorAll('[data-adjust-input]').forEach((el) => {
                el.addEventListener('click', () => {
                    adjustNumberInput(el.dataset.adjustInput, Number(el.dataset.adjustDelta || 0));
                });
            });
            document.querySelectorAll('[data-file-trigger]').forEach((el) => {
                el.addEventListener('click', (event) => {
                    if (event.target?.matches?.('input[type="file"]')) return;
                    document.getElementById(el.dataset.fileTrigger)?.click();
                });
            });
            document.getElementById('email-restore-file')?.addEventListener('change', (event) => {
                const file = event.target.files?.[0];
                const fileName = document.getElementById('email-restore-file-name');
                if (fileName) fileName.textContent = file?.name || '';
                if (file) restoreEmailsFromFile(file).finally(() => { event.target.value = ''; });
            });
            document.getElementById('csv-file')?.addEventListener('change', (event) => {
                const fileName = document.getElementById('csv-file-name');
                const name = event.target.files?.[0]?.name || '';
                if (fileName) {
                    fileName.textContent = name;
                    fileName.classList.toggle('has-file', Boolean(name));
                }
                loadCSV();
            });
            document.getElementById('site-card-file')?.addEventListener('change', (event) => {
                uploadSiteCardImage(event.target).catch(e => showAdminToast(describeError(e, '画像をアップロードできませんでした。')));
            });
            document.getElementById('project-icon-file')?.addEventListener('change', (event) => {
                uploadProjectIcon(event.target).catch(e => showAdminToast(describeError(e, 'アイコンをアップロードできませんでした。')));
            });
            document.getElementById('pdf-file')?.addEventListener('change', (event) => {
                const fileName = document.getElementById('pdf-file-name');
                const name = event.target.files?.[0]?.name || '';
                if (fileName) {
                    fileName.textContent = name;
                    fileName.classList.toggle('has-file', Boolean(name));
                }
                runAdminPrepAction('loadAnswers').catch(e => showAdminToast(describeError(e, '答案読み込みを開始できませんでした。')));
            });
            const actions = {
                'toggle-entry-open': toggleEntryOpen,
                'toggle-disclosure-open': toggleDisclosureOpen,
                'toggle-max-entries': toggleMaxEntries,
                'save-entry-period': saveEntryPeriod,
                'export-entries-csv': exportEntriesCSV,
                'open-admin-entry-modal': openAdminEntryModal,
                'close-admin-entry-modal': closeAdminEntryModal,
                'close-entry-edit-modal': closeEntryEditModal,
                'copy-admin-entry-template': copyAdminEntryTemplate,
                'download-admin-entry-receipt': downloadAdminEntryReceipt,
                'finish-admin-entry': finishAdminEntryFlow,
                'generate-pdf': () => runAdminPrepAction('generatePDF'),
                'toggle-select-all': toggleSelectAll,
                'batch-delete': batchDelete,
                'export-csv': exportCSV,
                'export-graded-pdf': runGradedPdfExport,
                'render-analytics': renderAnalytics,
                'export-analytics-csv': exportAnalyticsCSV,
                'load-project-members': loadProjectMembers,
                'clear-answers': clearAnswersAndScoring,
                'reset-project': resetProject,
                'delete-project': deleteProject,
                'rotate-project-key': rotateProjectKey,
                'retry-promotion-notices': retryPromotionNotices,
                'send-name-reentry-requests': sendNameReentryRequests,
                'send-disclosure-notices': sendDisclosureNotices,
                'delete-project-icon': deleteProjectIcon,
            };
            document.querySelectorAll('[data-action]').forEach((el) => {
                const eventName = el.matches('input, select, textarea') ? 'change' : 'click';
                el.addEventListener(eventName, () => {
                    const fn = actions[el.dataset.action];
                    if (!fn) return;
                    // ボタンを渡すのは、押したボタンの表示を変えるコピーの操作だけ（他の関数は引数なしで呼ぶ）
                    const takesButton = el.dataset.action === 'copy-admin-entry-template';
                    Promise.resolve(takesButton ? fn(el) : fn()).catch(e => showAdminToast(describeError(e, '操作できませんでした。')));
                });
            });
            document.getElementById('admin-logout-btn')?.addEventListener('click', logout);

            // ARIA tablist を初期化（キーボード操作 + aria 同期）
            if (typeof initTablist === 'function') initTablist('#admin-tabs');

            setupNotificationCenter();

            // 画面に見えているのは上のフェーズの並び(.phase-quick-nav)。下の .tab-btn は非表示でフォーカスできないので、
            // 矢印キー・Home・End の切り替えは、見えているほうに付ける(切り替わったタブにフォーカスも移す)。
            const quickNav = document.querySelector('.phase-quick-nav');
            // Safari はボタンをクリックしてもフォーカスしない。クリックしたタブにフォーカスを移し、そのまま矢印キーで動かせるようにする。
            quickNav?.querySelectorAll('.phase-quick-btn').forEach((button) => {
                button.addEventListener('click', () => {
                    if (document.activeElement !== button) button.focus({ preventScroll: true });
                });
            });
            quickNav?.addEventListener('keydown', (event) => {
                const buttons = Array.from(quickNav.querySelectorAll('.phase-quick-btn'));
                const index = buttons.indexOf(document.activeElement);
                if (index === -1) return;
                let next = null;
                if (event.key === 'ArrowRight') next = (index + 1) % buttons.length;
                else if (event.key === 'ArrowLeft') next = (index - 1 + buttons.length) % buttons.length;
                else if (event.key === 'Home') next = 0;
                else if (event.key === 'End') next = buttons.length - 1;
                if (next === null) return;
                event.preventDefault();
                buttons[next].focus();
                buttons[next].click();
            });
        }

        // ---- 通知センター(右上のベル) ----
        function formatNotificationTime(at) {
            const diff = Math.max(0, Date.now() - at);
            if (diff < 60 * 1000) return 'たった今';
            if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)}分前`;
            const d = new Date(at);
            const pad = (n) => String(n).padStart(2, '0');
            return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
        }

        function setupNotificationCenter() {
            const bell = document.getElementById('notif-bell');
            const badge = document.getElementById('notif-badge');
            const panel = document.getElementById('notif-panel');
            const list = document.getElementById('notif-list');
            const empty = document.getElementById('notif-empty');
            const clearBtn = document.getElementById('notif-clear');
            if (!bell || !badge || !panel || !list || !empty || !clearBtn || !window.CIQNotifications) return;

            const isOpen = () => !panel.hidden;
            // 開いたときの既読の位置。開いている間は、これより新しい通知に「未読」の印を付けておく(開いた瞬間に既読にしても、印は残す)
            let highlightAfter = 0;

            function renderBadge() {
                const unread = CIQNotifications.unreadCount();
                badge.hidden = unread === 0 || isOpen();
                badge.textContent = unread > 99 ? '99+' : String(unread);
                bell.setAttribute('aria-label', unread > 0 ? `通知センターを開く。未読${unread}件` : '通知センターを開く');
            }

            function renderList() {
                const { items } = CIQNotifications.state();
                list.textContent = '';
                empty.hidden = items.length > 0;
                clearBtn.hidden = items.length === 0;
                items.forEach((item) => {
                    const li = document.createElement('li');
                    li.className = `notif-item notif-${item.type}${item.at > highlightAfter ? ' is-unread' : ''}`;
                    const iconName = TOAST_ICONS[item.type];
                    if (iconName) li.appendChild(createIcon(iconName));
                    const text = document.createElement('span');
                    text.className = 'notif-text';
                    text.textContent = item.message;
                    const time = document.createElement('time');
                    time.className = 'notif-time';
                    time.textContent = formatNotificationTime(item.at);
                    li.append(text, time);
                    list.appendChild(li);
                });
            }

            function openPanel() {
                highlightAfter = CIQNotifications.state().readAt;
                renderList();           // 未読の印を付けたまま見せる
                panel.hidden = false;
                bell.setAttribute('aria-expanded', 'true');
                CIQNotifications.markAllRead();
                renderBadge();
            }

            function closePanel() {
                if (!isOpen()) return;
                panel.hidden = true;
                bell.setAttribute('aria-expanded', 'false');
                renderBadge();
            }

            bell.addEventListener('click', (event) => {
                event.stopPropagation();
                if (isOpen()) {
                    closePanel();
                } else {
                    openPanel();
                }
            });
            clearBtn.addEventListener('click', () => CIQNotifications.clear());
            panel.addEventListener('click', (event) => event.stopPropagation());
            document.addEventListener('click', closePanel);
            document.addEventListener('keydown', (event) => {
                if (event.key === 'Escape' && isOpen()) {
                    closePanel();
                    bell.focus({ preventScroll: true });
                }
            });

            // 開いている間に新しい通知が来たら、一覧に足して、そのまま既読にする(開いている=見えている)
            CIQNotifications.subscribe(() => {
                if (isOpen()) {
                    renderList();
                    if (CIQNotifications.unreadCount() > 0) CIQNotifications.markAllRead();   // 既読にしても、また通知が飛ぶ。未読があるときだけ
                }
                renderBadge();
            });
            renderBadge();
        }

        function setupPublicLinks() {
            const baseUrl = new URL('.', window.location.href).href;
            // 共有リンクは4本に集約(編集/キャンセル/遅刻/成績照会は my.html に統合)
            const links = {
                'registration-link': 'entry.html',
                'entry-link': 'entry_list.html',
                'my-link': 'my.html',
                'terms-link': 'terms.html',
            };

            Object.entries(links).forEach(([id, page]) => {
                const el = document.getElementById(id);
                if (!el) return;
                const url = `${baseUrl}${page}?pid=${encodeURIComponent(projectId)}`;
                el.href = url;
                el.textContent = url;
            });
            setSiteCardLink();
            refreshProjectIconLink();
        }

        function setSiteCardLink(cacheKey = '') {
            const el = document.getElementById('site-card-link');
            if (!el) return;
            let url = '';
            try { url = CIQSupabaseAPI.getSiteCardImageUrl(); } catch (_) { return; }
            el.href = cacheKey ? `${url}?t=${encodeURIComponent(cacheKey)}` : url;
            el.textContent = url;
        }

        function setUploadFileName(id, name) {
            const fileName = document.getElementById(id);
            if (!fileName) return;
            fileName.textContent = name;
            fileName.classList.toggle('has-file', Boolean(name));
        }

        // 画像のアップロード共通: JPEG/PNG を確かめ、縮めて再エンコードし(メタデータを落とし)、保存する
        async function uploadImageFromInput(input, options) {
            const file = input?.files?.[0];
            if (!file) return;
            const validation = CIQUploadValidation;
            setUploadFileName(options.fileNameId, file.name);
            let bitmap = null;
            let canvas = null;
            try {
                const fileCheck = await validation.validateCardImageFile(file);
                if (!fileCheck.ok) {
                    showAdminToast(fileCheck.message);
                    return;
                }
                try {
                    bitmap = await createImageBitmap(file);
                } catch (_) {
                    showAdminToast('画像を読み込めませんでした。ファイルを確認してください。');
                    return;
                }
                const sizeCheck = options.validateDimensions(bitmap.width, bitmap.height);
                if (!sizeCheck.ok) {
                    showAdminToast(sizeCheck.message);
                    return;
                }
                const out = options.outputSize(bitmap.width, bitmap.height);
                canvas = document.createElement('canvas');
                canvas.width = out.width;
                canvas.height = out.height;
                const ctx = canvas.getContext('2d');
                if (options.background) {
                    ctx.fillStyle = options.background;
                    ctx.fillRect(0, 0, out.width, out.height);
                }
                ctx.drawImage(bitmap, 0, 0, out.width, out.height);
                const blob = await new Promise((resolve, reject) => {
                    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('画像を変換できませんでした。'))), options.type, options.quality);
                });
                if (blob.size > options.maxBytes) {
                    showAdminToast('変換後の画像が大きすぎます。容量を小さくしてから、もう一度アップロードしてください。');
                    return;
                }
                await options.upload(blob);
                options.onDone?.();
                showAdminToast(options.successMessage, 'success');
            } finally {
                bitmap?.close?.();
                if (canvas) {
                    canvas.width = 0;
                    canvas.height = 0;
                }
                input.value = '';
                setUploadFileName(options.fileNameId, '');
            }
        }

        // 共有時の画像: 全大会で共通の1枚。JPEG にする(透過は白で埋める)
        function uploadSiteCardImage(input) {
            return uploadImageFromInput(input, {
                fileNameId: 'site-card-file-name',
                validateDimensions: CIQUploadValidation.validateCardImageDimensions,
                outputSize: CIQUploadValidation.cardOutputSize,
                background: '#ffffff',
                type: 'image/jpeg',
                quality: 0.9,
                maxBytes: CIQUploadValidation.CARD_IMAGE_MAX_BYTES,
                upload: blob => CIQSupabaseAPI.uploadSiteCardImage(blob),
                onDone: () => setSiteCardLink(String(Date.now())),
                successMessage: '共有時の画像を更新しました。',
            });
        }

        // 大会のアイコン: この大会だけ。PNG にする(透過を残す)
        function setProjectIconLink(exists, cacheKey = '') {
            const wrap = document.getElementById('project-icon-current');
            const el = document.getElementById('project-icon-link');
            if (!wrap || !el) return;
            wrap.hidden = !exists;
            if (!exists) return;
            const url = CIQSupabaseAPI.getProjectIconUrl(projectId);
            el.href = cacheKey ? `${url}?t=${encodeURIComponent(cacheKey)}` : url;
            el.textContent = url;
        }

        async function refreshProjectIconLink() {
            try {
                const res = await fetch(CIQSupabaseAPI.getProjectIconUrl(projectId), { method: 'HEAD', cache: 'no-cache' });
                setProjectIconLink(res.ok, String(Date.now()));
            } catch (_) {
                setProjectIconLink(false);
            }
        }

        function uploadProjectIcon(input) {
            return uploadImageFromInput(input, {
                fileNameId: 'project-icon-file-name',
                validateDimensions: CIQUploadValidation.validateIconImageDimensions,
                outputSize: CIQUploadValidation.iconOutputSize,
                background: '',
                type: 'image/png',
                quality: undefined,
                maxBytes: CIQUploadValidation.ICON_IMAGE_MAX_OUTPUT_BYTES,
                upload: blob => CIQSupabaseAPI.uploadProjectIcon(projectId, blob),
                onDone: () => setProjectIconLink(true, String(Date.now())),
                successMessage: '大会のアイコンを更新しました。',
            });
        }

        async function deleteProjectIcon() {
            if (!(await showConfirm('大会のアイコンを削除して、CIQ のロゴに戻しますか？'))) return;
            try {
                await CIQSupabaseAPI.deleteProjectIcon(projectId);
                setProjectIconLink(false);
                showAdminToast('大会のアイコンを削除しました。', 'success');
            } catch (e) {
                showAdminToast(describeError(e, 'アイコンを削除できませんでした。'));
            }
        }

        function fallbackCopy(text) {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.className = 'offscreen-copy-buffer';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
        }

        // コピーしたら、ボタンのアイコンを1.5秒だけチェック印にする（リンクのコピー全般で共通）。
        // 戻り値は成功したかどうか（コピーできないブラウザでは代替の方法を試す）。
        window.copyText = function(text, btn) {
            if (!text || !btn) return Promise.resolve(false);
            const originalNodes = [...btn.childNodes].map(node => node.cloneNode(true));
            // 文字つきのボタンは、チェック印と「コピーしました」に一時的に切り替える。アイコンだけのボタンはチェック印だけ。
            const hasLabel = btn.textContent.trim() !== '';
            function onSuccess() {
                setIconOnlyButton(btn, 'check');
                if (hasLabel) btn.append(' コピーしました');
                btn.classList.add('copy-success');
                setTimeout(() => {
                    btn.textContent = '';
                    btn.append(...originalNodes.map(node => node.cloneNode(true)));
                    btn.classList.remove('copy-success');
                }, 1500);
                return true;
            }
            if (navigator.clipboard && navigator.clipboard.writeText) {
                return navigator.clipboard.writeText(text).then(onSuccess).catch(() => {
                    fallbackCopy(text);
                    return onSuccess();
                });
            }
            fallbackCopy(text);
            return Promise.resolve(onSuccess());
        };

        window.copyUrl = function(linkId, btn) {
            const url = document.getElementById(linkId)?.href;
            if (!url) return;
            window.copyText(url, btn);
        };

        function registerAdminShortcuts() {
            // 画面のフェーズ番号(1 準備 / 2 公開 / 3 当日 / 4 採点 / 5 結果)と同じ番号にそろえる。設定は 6。
            KeyboardShortcuts.register('1', '準備フェーズ', () => switchTab('tab-prep'));
            KeyboardShortcuts.register('2', '公開フェーズ', () => switchTab('tab-entries'));
            KeyboardShortcuts.register('3', '当日フェーズ', () => switchTab('tab-checkin'));
            KeyboardShortcuts.register('4', '採点フェーズ', () => switchTab('tab-scan'));
            KeyboardShortcuts.register('5', '結果フェーズ', () => switchTab('tab-stats'));
            KeyboardShortcuts.register('6', '設定', () => switchTab('tab-settings'));
        }



        let totalQuestions = 100;
        let scoresData = {};
        let entryNumbers = [];
        let modelAnswers = [];
        let adminEntriesCount = 0;
        let adminProjectName = '';
        let adminProjectPublicKey = null;
        let requiredScorers = 3;
        let modelAnswersLoaded = false;

        function toLocalInputValue(isoValue) {
            if (!isoValue) return '';
            const d = new Date(isoValue);
            if (Number.isNaN(d.getTime())) return '';
            const pad = n => String(n).padStart(2, '0');
            return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
        }

        function normalizeSupabaseEntry(row) {
            return {
                ...row,
                entryNumber: row.entry_number,
                encryptedPII: row.encrypted_pii,
                entryName: row.entry_name,
                isChubu: row.is_chubu,
                checkedIn: row.checked_in,
                waitlistPromotedAt: row.waitlist_promoted_at,
                waitlistPromotionNotice: row.waitlist_promotion_notice,
            };
        }

        // 集計・アナリティクス・CSV・PDF が使うのは、確定で正解になった人だけ。
        // 問題ごとの受付番号の配列を1回で取る(確定結果や判定の全件は、1万件を超えて遅い)。
        async function refreshSupabaseScoringData() {
            const rows = await CIQSupabaseAPI.listCorrectEntries(projectId);
            const nextScores = {};
            for (const row of rows) {
                const correct = {};
                for (const entryNumber of row.entryNumbers) correct[entryNumber] = 'correct';
                nextScores[`__final__q${row.questionNumber}`] = correct;
            }
            scoresData = nextScores;
        }

        // 解答欄の画像の進み具合(「8,420 / 11,700 枚」)。全部できるまで、数秒ごとに更新する。画面が裏のときは、止める。
        let answerCellWatchTimer = 0;
        async function refreshAnswerCellProgress() {
            const box = document.getElementById('answer-cell-progress');
            if (!box) return true;
            try {
                const progress = await CIQSupabaseAPI.getAnswerCellProgress(projectId);
                const done = progress.totalCells === 0 || progress.readyCells >= progress.totalCells;
                box.hidden = done;
                if (!done) {
                    box.textContent = `解答欄の画像 ${progress.readyCells.toLocaleString('ja-JP')} / ${progress.totalCells.toLocaleString('ja-JP')} 枚を、サーバーで作成中です。この画面を閉じても進みます。`;
                }
                return done;
            } catch (e) {
                box.hidden = true;   // 管理者でないとき・取得できないときは、出さない
                return true;
            }
        }
        window.watchAnswerCellProgress = function watchAnswerCellProgress() {
            clearInterval(answerCellWatchTimer);
            const tick = async () => {
                if (document.hidden) return;
                const done = await refreshAnswerCellProgress();
                if (done) clearInterval(answerCellWatchTimer);
            };
            tick();
            answerCellWatchTimer = setInterval(tick, 4000);
        };

        async function initSupabaseAdmin() {
            const project = await CIQSupabaseAPI.getProject(projectId);
            totalQuestions = project.question_count || 100;
            requiredScorers = project.required_scorers || 3;
            adminProjectName = project.name || projectId;

            adminProjectPublicKey = project.rsa_public_key || null;
            window._adminPrivateKeyReadyPromise = ensureProjectPrivateKeyAvailable(project.rsa_public_key);
            window._adminPrivateKeyReadyPromise.then(() => refreshEmailRestoreSection()).catch(() => {});

            document.getElementById('question-count').value = totalQuestions;
            document.getElementById('stat-total').textContent = totalQuestions;

            document.getElementById('entry-open-toggle').checked = project.entry_open === true;
            if (project.period_start) {
                const val = toLocalInputValue(project.period_start);
                document.getElementById('entry-period-start').value = val;
                document.getElementById('dt-start-display').textContent = formatDtDisplay(val);
            }
            if (project.period_end) {
                const val = toLocalInputValue(project.period_end);
                document.getElementById('entry-period-end').value = val;
                document.getElementById('dt-end-display').textContent = formatDtDisplay(val);
            }
            if (project.waitlist_promotion_period_end) {
                const val = toLocalInputValue(project.waitlist_promotion_period_end);
                document.getElementById('waitlist-period-end').value = val;
                document.getElementById('dt-waitlist-end-display').textContent = formatDtDisplay(val);
            } else if (typeof updateWaitlistPromotionDeadlineDisplay === 'function') {
                updateWaitlistPromotionDeadlineDisplay();
            }
            if (project.max_entries && project.max_entries > 0) {
                document.getElementById('max-entries-toggle').checked = true;
                document.getElementById('max-entries-status').textContent = `${project.max_entries}人`;
                document.getElementById('max-entries-status').className = 'status-badge status-open';
                document.getElementById('max-entries-input-area').classList.remove('u-hidden');
                document.getElementById('setting-max-entries').value = project.max_entries;
            } else {
                document.getElementById('max-entries-toggle').checked = false;
                document.getElementById('max-entries-status').textContent = '制限なし';
                document.getElementById('max-entries-status').className = 'status-badge status-closed';
                document.getElementById('max-entries-input-area').classList.add('u-hidden');
            }
            updateEntryOpenStatus();

            const termsArea = document.getElementById('setting-terms');
            termsArea.value = project.terms || '';
            termsArea.dataset.saved = (project.terms || '').trim();
            const notifyEdit = document.getElementById('setting-notify-entry-edit');
            const notifyCancel = document.getElementById('setting-notify-entry-cancel');
            const notifyLate = document.getElementById('setting-notify-late-notice');
            if (notifyEdit) notifyEdit.checked = project.notify_entry_edit !== false;
            if (notifyCancel) notifyCancel.checked = project.notify_entry_cancel !== false;
            if (notifyLate) notifyLate.checked = project.notify_late_notice !== false;
            const disclosureToggle = document.getElementById('disclosure-open-toggle');
            if (disclosureToggle) disclosureToggle.checked = project.disclosure_enabled === true;
            if (project.disclosure_period_start) {
                const val = toLocalInputValue(project.disclosure_period_start);
                document.getElementById('disclosure-period-start').value = val;
                document.getElementById('dt-disclosure-start-display').textContent = formatDtDisplay(val);
            }
            if (project.disclosure_period_end) {
                const val = toLocalInputValue(project.disclosure_period_end);
                document.getElementById('disclosure-period-end').value = val;
                document.getElementById('dt-disclosure-end-display').textContent = formatDtDisplay(val);
            }
            if (typeof updateDisclosureOpenStatus === 'function') updateDisclosureOpenStatus();

            modelAnswers = makeEmptyModelAnswers(totalQuestions);
            updateAdminOverview();
        }

        async function loadModelAnswersOnce() {
            if (modelAnswersLoaded) return;
            modelAnswersLoaded = true;
            modelAnswers = makeEmptyModelAnswers(totalQuestions);
            try {
                const rows = await CIQSupabaseAPI.listModelAnswers(projectId);
                rows.forEach(row => {
                    const idx = Number(row.question_number) - 1;
                    if (idx >= 0 && idx < modelAnswers.length) {
                        modelAnswers[idx] = { answer: row.answer || '', altAnswers: row.altAnswers || [] };
                    }
                });
            } catch (e) {
                console.warn('模範解答の読み込みをスキップ:', e);
            }
            renderModelGrid();
        }

        function updateAdminOverview() {
            const entryStatus = document.getElementById('entry-open-status')?.textContent?.trim() || '読み込み中…';
            const disclosureStatus = document.getElementById('disclosure-open-status')?.textContent?.trim() || '読み込み中…';
            const entryCount = adminEntriesCount || (window._entriesRaw ? Object.keys(window._entriesRaw).length : 0);
            const done = document.getElementById('stat-done')?.textContent || '-';
            const conflict = document.getElementById('stat-conflict')?.textContent || '-';
            const total = totalQuestions || document.getElementById('stat-total')?.textContent || '-';
            const csvStatus = document.getElementById('csv-status');
            const outputReady = csvStatus?.classList.contains('ready');

            const setText = (id, text) => {
                const el = document.getElementById(id);
                if (el) el.textContent = text;
            };

            setText('overview-entry-status', entryStatus);
            setText('overview-entry-count', `参加者 ${entryCount} 名`);
            setText('overview-disclosure-status', disclosureStatus);
            setText('overview-disclosure-meta', '成績照会ページ');
            setText('overview-scoring-status', conflict !== '-' && Number(conflict) > 0 ? '要確認あり' : '進行中');
            setText('overview-scoring-count', `${done} / ${total} 問完了`);
            setText('overview-output-status', outputReady ? '出力可能' : '未完了');
            setText('overview-output-meta', outputReady ? 'CSV / PDF を出力できます' : '全問完了後に出力できます');

            // 要確認ステータスタイル（危険度に応じて色切替）
            const conflictNum = Number(conflict);
            const conflictTile = document.getElementById('status-tile-conflict');
            if (conflictTile) {
                conflictTile.classList.toggle('is-danger', Number.isFinite(conflictNum) && conflictNum > 0);
                conflictTile.classList.toggle('is-next', !(Number.isFinite(conflictNum) && conflictNum > 0) && disclosureStatus === '停止中');
            }
            setText('overview-conflict-count', Number.isFinite(conflictNum) ? (conflictNum > 0 ? `${conflictNum} 件` : '0') : '-');

            // タブの件数バッジを反映
            setTabCount('entries', entryCount, false);
            setTabCount('scan', adminScanCount, false);
            setTabCount('conflicts', Number.isFinite(conflictNum) ? conflictNum : '-', conflictNum > 0);
        }

        window.updateAdminOverview = updateAdminOverview;
        window.setAdminEntriesCount = function(count) {
            adminEntriesCount = count || 0;
            updateAdminOverview();
        };
        window.setAdminScanCount = function(count) {
            adminScanCount = Number.isFinite(Number(count)) ? Number(count) : null;
            updateAdminOverview();
        };

        // タブ切り替え（遅延ロード対応）
        const tabLoaded = { 'tab-entries': false, 'tab-prep': false, 'tab-checkin': false, 'tab-scan': false, 'tab-stats': false, 'tab-settings': false };

        function switchTab(tabId) {
            document.querySelectorAll('.tab-content').forEach(t => {
                t.classList.remove('active');
                t.hidden = true;
            });
            document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
            const panel = document.getElementById(tabId);
            panel.classList.add('active');
            panel.hidden = false;
            const btns = document.querySelectorAll('.tab-btn');
            // フェーズ順に依存しないよう data-tab-target で対応ボタンを引く
            const activeBtn = document.querySelector(`.tab-btn[data-tab-target="${tabId}"]`);
            activeBtn?.classList.add('active');
            document.querySelectorAll('.phase-quick-btn[data-tab-target]').forEach(btn => {
                const isActive = btn.dataset.tabTarget === tabId;
                btn.classList.toggle('active', isActive);
                if (isActive) btn.setAttribute('aria-current', 'step');
                else btn.removeAttribute('aria-current');
            });
            // ARIA 同期（initTablist が未初期化の場合のフォールバック込み）
            btns.forEach(b => {
                const isActive = b.classList.contains('active');
                b.setAttribute('aria-selected', isActive ? 'true' : 'false');
                b.tabIndex = isActive ? 0 : -1;
            });

            // 遅延ロード: 初回表示時のみデータ取得
            if (!tabLoaded[tabId]) {
                tabLoaded[tabId] = true;
                switch (tabId) {
                    case 'tab-entries':
                        loadAdminEntries();
                        break;
                    case 'tab-prep':
                        loadModelAnswersOnce();
                        break;
                    case 'tab-scan':
                        loadEntryList();
                        break;
                    case 'tab-settings':
                        if (typeof startProjectMembersAutoRefresh === 'function') startProjectMembersAutoRefresh();
                        else if (typeof loadProjectMembers === 'function') loadProjectMembers();
                        break;
                }
            }
            // 集計タブは毎回更新
            if (tabId === 'tab-stats') { updateStatsView(); refreshDisclosureNoticeSection(); }
            updateAdminOverview();
            activeBtn?.focus?.({ preventScroll: true });
        }

        // タブの件数バッジを更新（参加者数 / 答案数 / 要確認数）
        function setTabCount(name, count, warn) {
            document.querySelectorAll(`[data-tab-count="${name}"]`).forEach(el => {
                const hasCount = Number.isFinite(Number(count)) && Number(count) >= 0;
                el.textContent = hasCount ? count : '-';
                el.classList.toggle('has-warn', Boolean(warn) && Number(count) > 0);
                el.hidden = !hasCount;
            });
        }

        // ============================
        // 受付番号での手動受付(運営専用)
        // ============================
        // checkin.html は参加者が二次元コードをかざす前提の画面なので、番号だけで受付状態を書き換える操作は
        // そちらに置かず運営専用のこの画面に置く。サーバ側も owner/admin 限定にしてある。
        // 照会 -> 氏名・所属を目視確認 -> 確定 の2段階にして、打ち間違いで別人を受付済みにする事故も防ぐ。
        const MANUAL_CHECKIN_STATUS_LABEL = {
            registered: '参加',
            late: '遅刻',
            waitlist: 'キャンセル待ち',
            canceled: 'キャンセル',
        };

        function setupManualCheckIn() {
            const form = document.getElementById('manual-checkin-form');
            const input = document.getElementById('manual-checkin-number');
            const lookupBtn = document.getElementById('manual-checkin-lookup');
            const confirmBox = document.getElementById('manual-checkin-confirm');
            const nameEl = document.getElementById('manual-checkin-name');
            const subEl = document.getElementById('manual-checkin-sub');
            const stateEl = document.getElementById('manual-checkin-state');
            const commitBtn = document.getElementById('manual-checkin-commit');
            const undoBtn = document.getElementById('manual-checkin-undo');
            const cancelBtn = document.getElementById('manual-checkin-cancel');
            const statusEl = document.getElementById('manual-checkin-status');
            if (!form || !input || !confirmBox) return;

            // 照会結果。確定・取り消しはこの id をサーバへ送り返し、照会を経ない実行を防ぐ。
            let pending = null;

            function resetPanel() {
                pending = null;
                confirmBox.classList.add('u-hidden');
                input.value = '';
                input.focus();
            }

            function showPending(entry) {
                pending = entry;
                nameEl.textContent = `No.${padNum(entry.entryNumber)}`;
                setInlineParts(subEl, [`受付番号 ${padNum(entry.entryNumber)}`, entry?.affiliation, entry?.grade]);

                const statusLabel = MANUAL_CHECKIN_STATUS_LABEL[entry.status] || entry.status || '';
                const checkable = entry.status === 'registered' || entry.status === 'late';
                setInlineParts(stateEl, [entry.checkedIn ? '受付済み' : '未受付', statusLabel]);

                commitBtn.classList.toggle('u-hidden', Boolean(entry.checkedIn) || !checkable);
                undoBtn.classList.toggle('u-hidden', !entry.checkedIn);
                if (!checkable && !entry.checkedIn) {
                    setPageMessage(statusEl, 'この参加者は受付対象外です。状態を確認してください。', 'warning');
                }
                confirmBox.classList.remove('u-hidden');
            }

            async function withBusy(button, run) {
                const targets = [lookupBtn, commitBtn, undoBtn, cancelBtn, input].filter(Boolean);
                targets.forEach(el => { el.disabled = true; });
                try {
                    await run();
                } catch (e) {
                    setPageMessage(statusEl, describeError(e, '操作できませんでした。'), 'error');
                } finally {
                    targets.forEach(el => { el.disabled = false; });
                }
            }

            form.addEventListener('submit', (event) => {
                event.preventDefault();
                const value = Number(input.value);
                if (!Number.isInteger(value) || value <= 0) {
                    setPageMessage(statusEl, '受付番号を入力してください。', 'error');
                    return;
                }
                clearPageMessage(statusEl);
                withBusy(lookupBtn, async () => {
                    const entry = await CIQSupabaseAPI.lookupEntryByNumber(projectId, value);
                    showPending(entry);
                });
            });

            commitBtn?.addEventListener('click', () => {
                if (!pending) return;
                clearPageMessage(statusEl);
                withBusy(commitBtn, async () => {
                    const result = await CIQSupabaseAPI.checkInEntryManually(projectId, pending.entryNumber, pending.id);
                    const name = `No.${padNum(pending.entryNumber)}`;
                    if (result.result === 'already') {
                        setPageMessage(statusEl, `${name} はすでに受付済みです。`, 'warning');
                    } else if (result.result === 'success') {
                        setPageMessage(statusEl, `${name} を受付しました。`, 'success');
                    } else {
                        // 照会のあとに、キャンセル待ち・キャンセル済みに変わっていたとき。受付はされていない。
                        setPageMessage(statusEl, `${name} は、キャンセル待ちかキャンセルなので、受付できません。状態を確認してください。`, 'warning');
                    }
                    resetPanel();
                });
            });

            undoBtn?.addEventListener('click', async () => {
                if (!pending) return;
                const name = `No.${padNum(pending.entryNumber)}`;
                // 答案が読み込まれている人は、取り消すと順位・出力から外れる(採点は受付の前でもできるので続く。判定と答案は残る)。
                const pages = await CIQSupabaseAPI.listAnswerPages(projectId).catch(() => null);
                const hasAnswer = pages === null || pages.some(page => page.entry_id === pending.id);
                const effect = hasAnswer
                    ? `\n\n${name} の答案はすでに読み込まれています。取り消すと、順位・出力の対象から外れます（採点は続き、判定と答案は残ります。受付をやり直すと元に戻ります）。`
                    : '';
                const ok = await showConfirm(`${name} の受付を取り消します。${effect}\n\nよろしいですか？`, '取り消す');
                if (!ok) return;
                clearPageMessage(statusEl);
                withBusy(undoBtn, async () => {
                    const result = await CIQSupabaseAPI.undoCheckIn(projectId, pending.entryNumber, pending.id);
                    if (result.result === 'undone') {
                        setPageMessage(statusEl, `${name} の受付を取り消しました。`, 'success');
                    } else {
                        // すでに取り消されていた（別の端末で先に操作された）とき
                        setPageMessage(statusEl, `${name} は、受付済みではありません。取り消す内容がありませんでした。`, 'warning');
                    }
                    resetPanel();
                });
            });

            cancelBtn?.addEventListener('click', () => {
                clearPageMessage(statusEl);
                resetPanel();
            });
        }

        async function init() {
            setupAdminEventHandlers();
            setupManualCheckIn();
            setupPublicLinks();
            registerAdminShortcuts();
            if (typeof bindEmailSettingsAutosave === 'function') bindEmailSettingsAutosave();
            if (typeof bindTermsAutosave === 'function') bindTermsAutosave();

            await initSupabaseAdmin();
            // 作りかけの解答欄画像があれば、サーバーに続きを進めてもらう（権限がなければ何も起きない）
            CIQSupabaseAPI.requestServerCellGeneration(projectId).catch(() => {});
            watchAnswerCellProgress();
            const hash = location.hash.replace('#', '');
            if (hash && document.getElementById(hash)) {
                switchTab(hash);
            } else {
                tabLoaded['tab-entries'] = true;
                if (typeof loadAdminEntries === 'function') loadAdminEntries();
            }
        }

        // タブに残っている鍵が、この大会の公開鍵と対になっているか(別の大会の鍵を使わない・サーバーに保存しない)
        function privateKeyMatchesProject(privateKeyJwk, publicKeyJwk) {
            return !!privateKeyJwk && !!publicKeyJwk
                && privateKeyJwk.kty === 'RSA'
                && typeof privateKeyJwk.d === 'string' && privateKeyJwk.d !== ''
                && typeof privateKeyJwk.n === 'string' && privateKeyJwk.n === publicKeyJwk.n
                && privateKeyJwk.e === publicKeyJwk.e;
        }

        async function ensureProjectPrivateKeyAvailable(publicKeyJwk) {
            // 以前の版が端末に残した「鍵の機能が使えない」の印は使わない(残っていると鍵を取りに行かなくなる)
            try { localStorage.removeItem('projectKeyFunctionUnavailable'); } catch { /* noop */ }

            // ここまでは await の前なので、一覧の描画より先に、別の大会の鍵をタブから外せる
            const existingText = projectKeyStore.get();
            if (existingText) {
                let existing = null;
                try { existing = JSON.parse(existingText); } catch { existing = null; }
                if (privateKeyMatchesProject(existing, publicKeyJwk)) {
                    try {
                        await CIQSupabaseAPI.storeProjectPrivateKey(projectId, existing);
                    } catch (e) {
                        console.warn('大会の鍵の自動保管をスキップ:', e);
                    }
                    return;
                }
                // 別の大会の鍵(同じブラウザで別の大会を開いたときなど)。使わずに捨てて、サーバーから受け取る
                projectKeyStore.clear();
            }

            try {
                const privateKeyJwk = await CIQSupabaseAPI.fetchProjectPrivateKey(projectId);
                if (!privateKeyMatchesProject(privateKeyJwk, publicKeyJwk)) {
                    const mismatch = new Error('サーバーに保存されている鍵が、この大会の鍵と一致しません。');
                    mismatch.code = 'KEY_MISMATCH';
                    throw mismatch;
                }
                projectKeyStore.set(JSON.stringify(privateKeyJwk));
            } catch (e) {
                console.warn('大会の鍵の自動取得をスキップ:', e);
                // 鍵がないと参加者の氏名・メールを読めないので、理由を知らせる
                showAdminToast(e?.message || '大会の鍵を取得できませんでした。', 'error');
                // 鍵が一致しない・保存されていないときは、作り直しの案内を出す(作り直せるかはサーバーが改めて確かめる)
                if (e?.code === 'KEY_MISMATCH' || e?.status === 404) {
                    const repair = document.getElementById('project-key-repair');
                    if (repair) repair.hidden = false;
                }
            }
        }

        // ---------- メールアドレスの復元(大会の鍵を作り直す前の行) ----------
        // 古い鍵のまま・キャンセル済みでない行の数。鍵がこのタブにあるときだけ案内を出す。
        async function refreshEmailRestoreSection() {
            const section = document.getElementById('email-restore');
            if (!section) return;
            if (!projectKeyStore.get()) { section.hidden = true; return; }
            try {
                const [states, entries] = await Promise.all([
                    CIQSupabaseAPI.listEntryPiiStates(projectId),
                    CIQSupabaseAPI.listEntriesForAdmin(projectId),
                ]);
                const statusById = new Map(entries.map(e => [e.id, e.status]));
                const oldRows = states.filter(st => (st.pii_key_version ?? 0) < st.project_pii_key_version
                    && statusById.get(st.entry_id) && statusById.get(st.entry_id) !== 'canceled');
                section.hidden = oldRows.length === 0;
                const count = document.getElementById('email-restore-count');
                if (count) count.textContent = `まだ戻していない参加者は${oldRows.length}人です。キャンセル済みの人は数えていません。`;
            } catch (e) {
                console.warn('メールアドレスの復元の案内をスキップ:', e);
                section.hidden = true;
            }
        }

        async function restoreEmailsFromFile(file) {
            const msg = document.getElementById('email-restore-msg');
            const show = (text, type) => setPageMessage(msg, text, type);
            if (file.size > 20 * 1024 * 1024) { show('ファイルが大きすぎます。20 MB 以下のファイルにしてください。', 'error'); return; }
            if (!adminProjectPublicKey?.n) { show('大会の鍵を読み込めませんでした。ページを再読み込みしてください。', 'error'); return; }
            try {
                show('送信記録を読み込んでいます…', 'info');
                const logRows = CIQEmailRestore.parseDelimited(await file.text());
                if (!logRows.length || !('email' in logRows[0]) || !('mid' in logRows[0])) {
                    show('送信記録のファイルではないようです。Brevo の Logs から Download したファイルを選んでください。email と mid の列が要ります。', 'error');
                    return;
                }
                const [events, states, entries] = await Promise.all([
                    CIQSupabaseAPI.listEmailEventsForAdmin(projectId),
                    CIQSupabaseAPI.listEntryPiiStates(projectId),
                    CIQSupabaseAPI.listEntriesForAdmin(projectId),
                ]);
                const entryById = new Map(entries.map(e => [e.id, e]));
                const targets = states.filter(st => (st.pii_key_version ?? 0) < st.project_pii_key_version
                    && entryById.get(st.entry_id) && entryById.get(st.entry_id).status !== 'canceled');
                const candidates = CIQEmailRestore.buildRestoreCandidates(logRows, events);
                const items = [];
                for (const st of targets) {
                    const found = candidates.get(st.entry_id);
                    if (!found) continue;
                    const pii = CIQEmailRestore.buildRestoredPii(entryById.get(st.entry_id), found.email);
                    items.push({ entryId: st.entry_id, email: found.email, encryptedPii: await AppCrypto.encryptRSA(JSON.stringify(pii), adminProjectPublicKey) });
                }
                if (!items.length) {
                    show(`このファイルには、戻せるメールアドレスがありませんでした。まだ戻していない参加者は${targets.length}人です。期間がエントリーの期間を含んでいるか確かめてください。`, 'error');
                    return;
                }
                show(`${items.length}人分を照合して保存しています…`, 'info');
                const counts = { restored: 0, mismatch: 0, skipped: 0, invalid: 0 };
                for (let i = 0; i < items.length; i += 100) {
                    const res = await CIQSupabaseAPI.restoreEntryEmails(projectId, adminProjectPublicKey.n, items.slice(i, i + 100));
                    for (const key of Object.keys(counts)) counts[key] += res.counts?.[key] || 0;
                }
                items.length = 0;
                const missing = targets.length - counts.restored - counts.mismatch - counts.skipped - counts.invalid;
                const parts = [`${counts.restored}人のメールアドレスを戻しました。`];
                if (counts.mismatch) parts.push(`${counts.mismatch}人は、ログインに使うアドレスと一致しなかったので戻していません。`);
                if (missing > 0) parts.push(`${missing}人は、このファイルに送信記録がありませんでした。`);
                if (counts.skipped || counts.invalid) parts.push(`${counts.skipped + counts.invalid}人は、キャンセル済み・すでに戻した・形式の誤りなどで、戻せませんでした。`);
                show(parts.join(''), counts.restored ? 'success' : 'error');
                if (typeof loadAdminEntries === 'function') loadAdminEntries();
                refreshEmailRestoreSection();
            } catch (e) {
                show(describeError(e, 'メールアドレスを戻せませんでした。'), 'error');
            }
        }

        // 大会の鍵を作り直す(所有者だけ。サーバーは、保存済みの鍵が読めない状態のときだけ受け付ける)。
        // 新しい鍵の組はこのブラウザで作り、秘密鍵はサーバーに包んで保存する。
        async function rotateProjectKey() {
            if (!(await showConfirm(
                '大会の鍵を作り直しますか？\n\n' +
                'これから届くエントリーと、参加者に入れ直してもらった分は、新しい鍵で読めるようになります。\n' +
                '今ある個人情報(氏名・カナ・メール)は、作り直しても読めないままです。\n' +
                '作り直すと、元に戻せません。',
                '作り直す'
            ))) return;
            const btn = document.querySelector('[data-action="rotate-project-key"]');
            if (btn) btn.disabled = true;
            try {
                const { publicKeyJwk, privateKeyJwk } = await AppCrypto.generateRSAKeyPair();
                await CIQSupabaseAPI.rotateProjectKey(projectId, publicKeyJwk, privateKeyJwk);
                projectKeyStore.set(JSON.stringify(privateKeyJwk));
                document.getElementById('project-key-repair').hidden = true;
                showAdminToast('大会の鍵を作り直しました。', 'success');
                adminProjectPublicKey = publicKeyJwk;
                refreshEmailRestoreSection();
                if (typeof loadAdminEntries === 'function') loadAdminEntries();
            } catch (e) {
                showAdminToast(describeError(e, '大会の鍵を作り直せませんでした。'), 'error');
            } finally {
                if (btn) btn.disabled = false;
            }
        }

        // init() は admin_settings.js（最後に読み込まれるスクリプト）の末尾で呼び出し
