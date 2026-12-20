// my.js — マイエントリー(参加者ハブ)
// 1回の認証で: 受付番号+二次元コードの確認 / エントリー内容の編集 / 遅刻連絡 / 成績照会 / キャンセル。
// 認証状態は my-entry が発行する短命トークンを sessionStorage に保持する
// (タブを閉じると消える。パスワードはどこにも保存しない)。

const params = new URLSearchParams(location.search);
const projectId = params.get('pid') || params.get('projectId') || params.get('project') || session.get('projectId');
const SESSION_KEY = projectId ? `ciqMy:${projectId}` : '';

let projectSettings = null;
let publicKeyJwk = null;
let mySession = null;   // { token, expiresAt, email }
let myEntryData = null; // my-entry の entry
let myCapabilities = {};
let qrSvgText = '';
let resultRequested = false; // 成績照会をこのログインで取りに行ったか

// ---------- 小道具 ----------

function el(id) { return document.getElementById(id); }

function showEl(node) { node?.classList.remove('u-hidden'); if (node) node.hidden = false; }
function hideEl(node) { node?.classList.add('u-hidden'); }

function setMsg(id, msg, type) {
    const box = el(id);
    if (!box) return;
    if (msg) setPageMessage(box, msg, type || 'info');
    else clearPageMessage(box);
}

async function sendParticipantActionEmail(sendFn, payload, failureLabel) {
    if (typeof sendFn !== 'function') return true;
    try {
        await sendFn(mySession.email, payload);
        return true;
    } catch (error) {
        console.warn(`${failureLabel}メール送信失敗:`, error);
        showToast(`${failureLabel}は済みましたが、確認メールを送信できませんでした。`, 'warning');
        return false;
    }
}

function setBusy(button, busy, label) {
    if (!button) return;
    button.disabled = busy;
    if (label) button.textContent = label;
}

function isEntryCurrentlyOpen() {
    if (!projectSettings || projectSettings.entryOpen !== true) return false;
    const now = Date.now();
    const start = projectSettings.periodStart ? new Date(projectSettings.periodStart).getTime() : null;
    const end = projectSettings.periodEnd ? new Date(projectSettings.periodEnd).getTime() : null;
    if (Number.isFinite(start) && start > now) return false;
    if (Number.isFinite(end) && end < now) return false;
    return true;
}

function getEntryClosedReason() {
    if (!projectSettings || projectSettings.entryOpen !== true) return '現在、エントリーは停止中です。';
    const now = Date.now();
    const start = projectSettings.periodStart ? new Date(projectSettings.periodStart) : null;
    const end = projectSettings.periodEnd ? new Date(projectSettings.periodEnd) : null;
    if (start && start.getTime() > now) return `エントリーはまだ開始されていません。開始：${formatDateTimeJa(start)}`;
    if (end && end.getTime() < now) return `エントリーは終了しました。終了：${formatDateTimeJa(end)}`;
    return '現在、再エントリーできません。';
}

function getParticipantActionPayload() {
    if (!projectId) throw new Error('大会情報が見つかりません。URLを確認してください。');
    if (!mySession?.token) throw new Error('セッションの有効期限が切れました。もう一度ログインしてください。');
    return { projectId, token: mySession.token };
}

function readStoredSession() {
    if (!SESSION_KEY) return null;
    try {
        const raw = sessionStorage.getItem(SESSION_KEY);
        if (!raw) return null;
        const data = JSON.parse(raw);
        if (!data?.token || !data?.email) return null;
        if (Number.isFinite(data.expiresAt) && Date.now() > data.expiresAt) return null;
        return data;
    } catch {
        return null;
    }
}

function storeSession(data) {
    mySession = data;
    if (!SESSION_KEY) return;
    try {
        if (data) sessionStorage.setItem(SESSION_KEY, JSON.stringify(data));
        else sessionStorage.removeItem(SESSION_KEY);
    } catch { /* storage 不可でもページ内では動作する */ }
}

// 復帰不能な状態は「何が起きたか」を見出しで、「次に何をするか」を本文で示す。
// 枠で囲わず、ページそのものの状態として表示する。
function showFatal(title, detail = '') {
    const container = document.querySelector('.page-container');
    if (!container) return;
    container.textContent = '';
    const state = document.createElement('div');
    state.className = 'error-state';
    state.setAttribute('role', 'alert');
    const heading = document.createElement('p');
    heading.className = 'error-state-title';
    heading.textContent = title;
    state.appendChild(heading);
    if (detail) {
        const p = document.createElement('p');
        p.className = 'error-state-detail';
        p.textContent = detail;
        state.appendChild(p);
    }
    container.appendChild(state);
}

// ---------- 初期化 ----------

async function init() {
    if (!projectId) {
        showFatal('大会が特定できません', 'エントリー完了メールに記載されたマイエントリーのリンクから開いてください。');
        return;
    }

    el('my-terms-link').href = `terms.html?pid=${encodeURIComponent(projectId)}`;

    try {
        if (!window.CIQSupabaseAPI?.isEnabled?.()) throw new Error('Supabase設定が見つかりません。');
        projectSettings = await CIQSupabaseAPI.getPublicSettings(projectId);
        if (!projectSettings) {
            location.replace(new URL('404.html', location.href).href);
            return;
        }
        publicKeyJwk = projectSettings?.publicKey || null;
        const name = projectSettings?.projectName || projectId;
        el('my-title').textContent = name;
        document.title = `マイエントリー - ${name}`;
    } catch (e) {
        el('my-title').textContent = projectId;
        console.error(e);
    }

    // 有効なトークンがあれば再認証なしで復帰
    const stored = readStoredSession();
    if (stored) {
        mySession = stored;
        const ok = await loadHub({ silent: true });
        if (ok) return;
        storeSession(null);
    }
    showAuth();
}

function showAuth(message) {
    hideEl(el('hub'));
    showEl(el('auth-card'));
    if (message) setMsg('auth-msg', message, 'error');
    if (mySession?.email) el('f-email').value = mySession.email;
}

// ---------- 認証 ----------

async function authenticate(event) {
    event?.preventDefault();
    const form = el('auth-card');
    // type="email" のブラウザ検証は全角を弾くため、検証の前に半角へ直す
    el('f-email').value = normalizeEmailInput(el('f-email').value);
    if (!form.reportValidity()) return;

    const email = el('f-email').value;
    const pw = el('f-password').value.trim();

    const btn = el('auth-btn');
    setBusy(btn, true, '確認中…');
    setMsg('auth-msg', '', '');

    try {
        const emailHash = await AppCrypto.hashPassword(email.toLowerCase());
        const pwHash = await AppCrypto.hashPassword(pw);
        const data = await CIQSupabaseAPI.myEntry({
            projectId,
            emailHash,
            disclosurePasswordHash: pwHash,
        });
        storeSession({ token: data.token, expiresAt: data.tokenExpiresAt, email });
        applyHubData(data);
        hideEl(el('auth-card'));
        showEl(el('hub'));
    } catch (err) {
        setMsg('auth-msg', describeError(err, 'ログインできませんでした。'), 'error');
    } finally {
        setBusy(btn, false, 'ログイン');
    }
}

async function loadHub({ silent = false } = {}) {
    try {
        const data = await CIQSupabaseAPI.myEntry({ projectId, token: mySession.token });
        storeSession({ ...mySession, token: data.token, expiresAt: data.tokenExpiresAt });
        applyHubData(data);
        hideEl(el('auth-card'));
        showEl(el('hub'));
        return true;
    } catch (err) {
        // サーバーが認めなかったトークン（期限切れ・エントリーなし）は、残しても使えない。通信の失敗のときは残す。
        if (err?.status === 401 || err?.status === 404) storeSession(null);
        if (!silent) showAuth(describeError(err, 'もう一度ログインしてください。'));
        return false;
    }
}

function logout() {
    storeSession(null);
    mySession = null;
    myEntryData = null;
    el('f-password').value = '';
    hideEl(el('result-view'));
    hideEl(el('share-area'));
    el('share-preview').textContent = '';
    showEl(el('view-result-btn'));
    showEl(el('result-lead'));
    setMsg('result-msg', '', '');
    resultRequested = false;
    shareBlob = null;
    showAuth();
    setMsg('auth-msg', '', '');
}

// ---------- パスワードの再発行 ----------
// 見た目と操作はエントリーフォームのメール認証（6桁のボックス、貼り付け、60秒の再送待ち）に合わせる。

let resetSignature = '';
let resetExpiresAt = 0;
let resetEmail = '';
let resetCooldown = null;

function resetBoxes() {
    return Array.from(document.querySelectorAll('#verify-code-boxes .verify-code-box'));
}

function resetCode() {
    return resetBoxes().map((box) => box.value).join('');
}

function setResetCode(value) {
    const digits = String(value || '').replace(/\D/g, '').slice(0, 6).split('');
    resetBoxes().forEach((box, index) => { box.value = digits[index] || ''; });
}

function focusResetBox(index = 0) {
    const boxes = resetBoxes();
    boxes[Math.max(0, Math.min(index, boxes.length - 1))]?.focus();
}

// 6桁そろったら「認証してパスワードを再発行」を押したのと同じ扱いにする。
function autoVerifyResetIfComplete() {
    const btn = el('reset-verify-btn');
    if (resetCode().length === 6 && btn && !btn.disabled) verifyAndReset();
}

function setupResetBoxes() {
    const boxes = resetBoxes();
    boxes.forEach((input, index) => {
        input.addEventListener('input', () => {
            const digits = input.value.replace(/\D/g, '');
            if (digits.length > 1) {
                const current = resetCode();
                setResetCode(current.slice(0, index) + digits + current.slice(index + 1));
                focusResetBox(Math.min(index + digits.length, boxes.length - 1));
                autoVerifyResetIfComplete();
                return;
            }
            input.value = digits;
            if (digits && index < boxes.length - 1) focusResetBox(index + 1);
            autoVerifyResetIfComplete();
        });
        input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
                event.preventDefault();
                if (!el('reset-verify-btn').disabled) verifyAndReset();
                return;
            }
            if (event.key === 'Backspace' && !input.value && index > 0) {
                event.preventDefault();
                boxes[index - 1].value = '';
                focusResetBox(index - 1);
            }
        });
        input.addEventListener('paste', (event) => {
            const text = event.clipboardData?.getData('text') || '';
            if (!text) return;
            event.preventDefault();
            setResetCode(text);
            focusResetBox(Math.min(text.replace(/\D/g, '').length, boxes.length - 1));
            autoVerifyResetIfComplete();
        });
    });
}

function setResetButton(button, text, iconName) {
    button.textContent = '';
    if (iconName) button.append(createIcon(iconName), ' ');
    button.appendChild(document.createTextNode(text));
}

function startResetCooldown() {
    let sec = 60;
    const btn = el('reset-resend-btn');
    showEl(btn);
    btn.disabled = true;
    setResetButton(btn, `${sec}秒`, 'clock');
    clearInterval(resetCooldown);
    resetCooldown = setInterval(() => {
        sec -= 1;
        if (sec <= 0) {
            clearInterval(resetCooldown);
            btn.disabled = false;
            setResetButton(btn, '再送信', 'rotate-right');
        } else {
            setResetButton(btn, `${sec}秒`, 'clock');
        }
    }, 1000);
}

function openReset() {
    hideEl(el('auth-card'));
    showEl(el('reset-card'));
    el('r-email').value = el('f-email').value;
    el('r-email').disabled = false;
    setResetCode('');
    resetSignature = '';
    clearInterval(resetCooldown);
    hideEl(el('reset-code-area'));
    hideEl(el('reset-resend-btn'));
    showEl(el('reset-send-btn'));
    setMsg('reset-msg', '', '');
    CIQTurnstile.render('turnstile-reset', 'send_verification');
}

function closeReset() {
    clearInterval(resetCooldown);
    hideEl(el('reset-card'));
    showEl(el('auth-card'));
}

async function sendResetCode(isResend) {
    const input = el('r-email');
    const email = normalizeEmailInput(input.value);
    input.value = email;
    if (!email) { setMsg('reset-msg', 'メールアドレスを入力してください。', 'error'); return; }
    if (!isValidEmailAddress(email)) {
        setMsg('reset-msg', '正しいメールアドレスを入力してください。全角の文字や空白が入っていないか確認してください。', 'error');
        return;
    }
    const btn = el(isResend ? 'reset-resend-btn' : 'reset-send-btn');
    btn.disabled = true;
    setResetButton(btn, '送信中…', 'spinner');
    setMsg('reset-msg', '認証コードを送信しています…', 'info');

    const name = projectSettings?.projectName || projectId;
    const result = await CIQEmail.sendVerificationCode(
        email, name, name + ' 実行委員会', CIQTurnstile.token('turnstile-reset'), 'password_reset',
    );
    CIQTurnstile.reset('turnstile-reset');

    if (!result || !result.success) {
        setMsg('reset-msg', result?.error || '認証コードを送信できませんでした。時間をおいてもう一度お試しください。', 'error');
        btn.disabled = false;
        if (isResend) setResetButton(btn, '再送信', 'rotate-right');
        else setResetButton(btn, '認証コードを送信', 'paper-plane');
        return;
    }
    resetSignature = result.signature;
    resetExpiresAt = result.expiresAt;
    resetEmail = email;
    input.disabled = true;
    hideEl(el('reset-send-btn'));
    showEl(el('reset-code-area'));
    setResetCode('');
    focusResetBox(0);
    setMsg('reset-msg', `${email} に認証コードを送信しました。`, 'success');
    startResetCooldown();
}

async function verifyAndReset() {
    const code = resetCode();
    if (code.length !== 6) { setMsg('reset-msg', '6桁の認証コードを入力してください。', 'error'); return; }
    const btn = el('reset-verify-btn');
    btn.disabled = true;
    setResetButton(btn, '確認中…', 'spinner');
    setMsg('reset-msg', '', '');
    try {
        const verified = await CIQEmail.verifyCode(resetEmail, code, resetSignature, resetExpiresAt, projectId);
        if (!verified.verified) {
            setMsg('reset-msg', '認証コードが正しくないか、有効期限が切れています。入力内容を確認してください。', 'error');
            setResetCode('');
            focusResetBox(0);
            return;
        }
        const name = projectSettings?.projectName || projectId;
        const sent = await CIQEmail.resetPassword(resetEmail, name, name + ' 実行委員会', verified.emailVerifiedToken, projectId);
        if (!sent.success) {
            setMsg('reset-msg', sent.error || 'パスワードを再発行できませんでした。時間をおいてもう一度お試しください。', 'error');
            return;
        }
        // 新しいパスワードは画面に出さない。エントリー時と同じく、メールで届ける。
        const doneEmail = resetEmail;
        closeReset();
        el('f-email').value = doneEmail;
        el('f-password').value = '';
        setMsg('auth-msg', `新しいパスワードを ${doneEmail} に送信しました。メールを確認して、ログインしてください。`, 'success');
    } catch (err) {
        setMsg('reset-msg', describeError(err, 'パスワードを再発行できませんでした。時間をおいてもう一度お試しください。'), 'error');
    } finally {
        btn.disabled = false;
        setResetButton(btn, '認証してパスワードを再発行', 'check-circle');
    }
}

// ---------- ハブ描画 ----------

const STATUS_LABELS = {
    registered: { status: 'success', label: '参加' },
    waitlist: { status: 'warning', label: 'キャンセル待ち' },
    late: { status: 'info', label: '遅刻' },
    canceled: { status: 'danger', label: 'キャンセル' },
};

function applyHubData(data) {
    myEntryData = data.entry || {};
    myCapabilities = data.capabilities || {};
    qrSvgText = data.qrSvg || '';

    if (data.projectName) {
        el('my-title').textContent = data.projectName;
        document.title = `マイエントリー - ${data.projectName}`;
    }

    // 状態
    const statusRow = el('my-status');
    statusRow.textContent = '';
    const meta = STATUS_LABELS[myEntryData.status] || { status: 'neutral', label: myEntryData.status || '不明' };
    statusRow.appendChild(renderStatusBadge(meta));
    if (myEntryData.checkedIn) {
        statusRow.appendChild(renderStatusBadge({ status: 'success', label: '受付済み' }));
    }

    // 受付番号
    el('my-number').textContent = String(myEntryData.entryNumber ?? '').padStart(3, '0');

    // 二次元コード
    renderQr();

    // エントリー内容
    renderSummary();

    // 各セクションの表示可否
    el('open-edit-btn').hidden = !myCapabilities.editable;
    const note = el('summary-note');
    if (!myCapabilities.editable && myEntryData.status !== 'canceled') {
        note.hidden = false;
        note.textContent = myEntryData.checkedIn
            ? '受付済みのため、内容の変更はできません。変更が必要な場合は運営へ連絡してください。'
            : '現在、エントリー内容の変更はできません。';
    } else {
        note.hidden = true;
    }

    el('late-section').hidden = !myCapabilities.canMarkLate;
    el('result-section').hidden = !myCapabilities.disclosureOpen;
    // 成績照会の期間中は、ボタンを押さなくても最初から画像を出す(失敗したときはボタンでやり直せる)
    if (myCapabilities.disclosureOpen && !resultRequested) {
        resultRequested = true;
        viewResult();
    }
    el('cancel-section').hidden = !myCapabilities.cancellable;
    renderReentrySection();
    renderNameReentrySection();

    hideEl(el('edit-section'));
}

// ---------- 氏名・カナの入れ直し ----------
// 大会の鍵を作り直した大会で、氏名・カナを確認できなくなった人に、入れ直してもらう。
// 入れ直しが要る人はいつでも、入れ直した人は期限まで書き直せる(サーバーが同じ条件で確かめる)。

function renderNameReentrySection() {
    const section = el('name-reentry-section');
    if (!section) return;
    const state = myCapabilities.nameReentry || {};
    // 入れ直した人は、受付中ならエントリー内容の編集で氏名も書き直せるので、出さない
    if (!state.available || (!state.required && myCapabilities.editable)) {
        section.hidden = true;
        return;
    }
    section.hidden = false;
    // まだの人には、いちばん上に出す。入れ直した人には、エントリー内容の下に、ボタンだけ出す
    const hub = el('hub');
    if (state.required) {
        if (hub.firstElementChild !== section) hub.prepend(section);
        el('name-reentry-open-btn').hidden = true;
        el('name-reentry-form').hidden = false;
    } else {
        el('summary-section').after(section);
        el('name-reentry-open-btn').hidden = false;
        el('name-reentry-form').hidden = true;
    }
    const parsed = state.deadline ? new Date(state.deadline) : null;
    // 期限が過ぎたあとは、期限を書かない(入れ直しが要る人は、期限のあとも入れられる)
    const deadline = parsed && !Number.isNaN(parsed.getTime()) && parsed.getTime() > Date.now() ? parsed : null;
    // 期限は「その時刻になったら締め切り」なので、画面には1分前を出す(0:00 なら前の日の 23:59)
    const shown = deadline ? formatDateTimeJa(new Date(deadline.getTime() - 60 * 1000)) : '';
    const until = deadline ? `${shown}までに` : '';
    el('name-reentry-heading').textContent = state.required ? '氏名の再入力のお願い' : '氏名の書き直し';
    el('name-reentry-lead').textContent = state.required
        ? `システムの不具合により、エントリーの際に入力いただいた氏名とフリガナを確認できなくなりました。お手数ですが、${until}もう一度入力してください。氏名とフリガナは公開されません。`
        : `氏名とフリガナは入力済みです。${deadline ? `${shown}まで、` : ''}書き直すことができます。氏名とフリガナは公開されません。`;
    el('name-reentry-btn').textContent = '氏名を保存する';
    setMsg('name-reentry-msg', '', '');
}

async function saveNameReentry(event) {
    event?.preventDefault();
    const form = el('name-reentry-form');
    if (!form.reportValidity()) return;

    const familyName = el('n-family-name').value.trim();
    const firstName = el('n-first-name').value.trim();
    const familyNameKana = el('n-family-kana').value.trim();
    const firstNameKana = el('n-first-kana').value.trim();
    if (!/^[ァ-ヴー]+$/.test(familyNameKana) || !/^[ァ-ヴー]+$/.test(firstNameKana)) {
        setMsg('name-reentry-msg', 'カナは全角カタカナで入力してください。', 'error');
        return;
    }

    const btn = el('name-reentry-btn');
    const label = btn.textContent;
    setBusy(btn, true, '保存中…');
    setMsg('name-reentry-msg', '保存しています…', '');
    try {
        // 大会の鍵は作り直されていることがあるので、保存の直前に今の公開鍵を読み直す
        const settings = await CIQSupabaseAPI.getPublicSettings(projectId);
        if (settings?.publicKey) {
            projectSettings = settings;
            publicKeyJwk = settings.publicKey;
        }
        if (!publicKeyJwk?.n) throw new Error('セキュリティキーが取得できません');
        const piiData = {
            email: mySession.email,
            familyName, firstName, familyNameKana, firstNameKana,
            affiliation: myEntryData.affiliation || '',
            grade: myEntryData.grade || '',
            entryName: myEntryData.entryName || '',
            isChubu: myEntryData.isChubu === true,
            message: myEntryData.message || '',
            inquiry: myEntryData.inquiry || '',
        };
        const encryptedPII = await AppCrypto.encryptRSA(JSON.stringify(piiData), publicKeyJwk);
        await CIQSupabaseAPI.reenterEntryNames({
            ...getParticipantActionPayload(),
            email: mySession.email,
            publicKeyN: publicKeyJwk.n,
            encryptedPii: encryptedPII,
        });
        for (const id of ['n-family-name', 'n-first-name', 'n-family-kana', 'n-first-kana']) el(id).value = '';
        showToast('氏名を保存しました。ご協力ありがとうございました。', 'success');
        await loadHub();
    } catch (err) {
        setMsg('name-reentry-msg', describeError(err, '保存できませんでした。時間をおいてもう一度お試しください。'), 'error');
    } finally {
        // 保存できたときは、描き直しでボタンの文言が変わっているので、そのままにする
        btn.disabled = false;
        if (btn.textContent === '保存中…') btn.textContent = label;
    }
}

function renderReentrySection() {
    const section = el('reentry-section');
    const note = el('reentry-note');
    const link = el('reentry-link');
    if (!section || !note || !link) return;

    if (myEntryData.status !== 'canceled') {
        section.hidden = true;
        return;
    }

    section.hidden = false;
    const entryUrl = new URL('entry.html', location.href);
    entryUrl.searchParams.set('pid', projectId);
    entryUrl.searchParams.set('reentry', '1');
    link.href = entryUrl.href;

    if (isEntryCurrentlyOpen()) {
        note.textContent = 'キャンセルした方も、通常と同じ手順で再エントリーできます。新しい受付番号・パスワード・二次元コードが発行されます。';
        link.hidden = false;
    } else {
        note.textContent = getEntryClosedReason();
        link.hidden = true;
    }
}

function renderQr() {
    const wrap = el('my-qr-wrap');
    const img = el('my-qr');
    if (!qrSvgText) {
        wrap.hidden = true;
        return;
    }
    const blob = new Blob([qrSvgText], { type: 'image/svg+xml;charset=utf-8' });
    if (img.dataset.blobUrl) URL.revokeObjectURL(img.dataset.blobUrl);
    const url = URL.createObjectURL(blob);
    img.src = url;
    img.dataset.blobUrl = url;
    wrap.hidden = false;
}

async function downloadQr() {
    if (!qrSvgText) return;
    try {
        const blob = new Blob([qrSvgText], { type: 'image/svg+xml;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const image = new Image();
        await new Promise((resolve, reject) => {
            image.onload = resolve;
            image.onerror = () => reject(new Error('二次元コード画像を読み込めませんでした。'));
            image.src = url;
        });
        const size = 720;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, size, size);
        ctx.drawImage(image, 40, 40, size - 80, size - 80);
        URL.revokeObjectURL(url);
        const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
        const a = document.createElement('a');
        a.href = URL.createObjectURL(pngBlob);
        a.download = `checkin_qr_${String(myEntryData?.entryNumber ?? '').padStart(3, '0')}.png`;
        a.click();
    } catch (e) {
        showToast(describeError(e, '二次元コード画像を保存できませんでした。'), 'error');
    }
}

const SUMMARY_FIELDS = [
    ['entryName', 'エントリーネーム'],
    ['affiliation', '所属'],
    ['grade', '学年'],
    ['message', '意気込み'],
    ['inquiry', '運営への連絡'],
];

function renderSummary() {
    const dl = el('my-summary');
    dl.textContent = '';
    SUMMARY_FIELDS.forEach(([key, label]) => {
        const value = myEntryData[key];
        if (!value) return;
        const row = document.createElement('div');
        row.className = 'my-summary-row';
        const dt = document.createElement('dt');
        dt.textContent = label;
        const dd = document.createElement('dd');
        dd.textContent = value;
        row.append(dt, dd);
        dl.appendChild(row);
    });
    if (myEntryData.isChubu) {
        const row = document.createElement('div');
        row.className = 'my-summary-row';
        const dt = document.createElement('dt');
        dt.textContent = '地域';
        const dd = document.createElement('dd');
        dd.textContent = '中部地方';
        row.append(dt, dd);
        dl.appendChild(row);
    }
}

// ---------- 編集 ----------

// フォームを開いたときの値。保存のときに一緒に送り、サーバーは「ここから変えた欄」だけを書く
// (開いたあとに運営が直した欄を、触っていないのに古い値で上書きしないため)。
let editBaseProfile = null;

function openEdit() {
    editBaseProfile = {
        entryName: myEntryData.entryName || '',
        affiliation: myEntryData.affiliation || '',
        grade: myEntryData.grade || '',
        message: myEntryData.message || '',
    };
    el('e-affiliation').value = myEntryData.affiliation || '';
    el('e-grade').value = myEntryData.grade || '';
    document.querySelector('#e-grade')?.dispatchEvent(new Event('change'));
    el('e-chubu').checked = myEntryData.isChubu === true;
    el('e-entry-name').value = myEntryData.entryName || '';
    el('e-message').value = myEntryData.message || '';
    el('e-inquiry').value = myEntryData.inquiry || '';
    setMsg('edit-msg', '', '');
    showEl(el('edit-section'));
    el('edit-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function saveEdit(event) {
    event?.preventDefault();
    const form = el('edit-card');
    if (!form.reportValidity()) return;

    const familyName = el('e-family-name').value.trim();
    const firstName = el('e-first-name').value.trim();
    const familyNameKana = el('e-family-kana').value.trim();
    const firstNameKana = el('e-first-kana').value.trim();
    const affiliation = el('e-affiliation').value.trim();
    const grade = el('e-grade').value;
    const isChubu = el('e-chubu').checked;
    const entryName = el('e-entry-name').value.trim();
    const message = el('e-message').value.trim();
    const inquiry = el('e-inquiry').value.trim();

    if (!/^[ァ-ヴー]+$/.test(familyNameKana) || !/^[ァ-ヴー]+$/.test(firstNameKana)) {
        setMsg('edit-msg', 'カナは全角カタカナで入力してください。', 'error');
        return;
    }

    const btn = el('save-btn');
    setBusy(btn, true, '保存中…');
    setMsg('edit-msg', '更新しています…', '');

    try {
        if (!publicKeyJwk) throw new Error('セキュリティキーが取得できません');
        const piiData = {
            email: mySession.email,
            familyName, firstName, familyNameKana, firstNameKana,
            affiliation, grade, entryName, isChubu,
            message, inquiry,
        };
        const encryptedPII = await AppCrypto.encryptRSA(JSON.stringify(piiData), publicKeyJwk);

        const result = await CIQSupabaseAPI.editEntry({
            ...getParticipantActionPayload(),
            publicKeyN: publicKeyJwk.n,
            encryptedPii: encryptedPII,
            publicProfile: {
                entryName, affiliation, grade, message, inquiry, isChubu,
            },
            ...(editBaseProfile ? { baseProfile: editBaseProfile } : {}),
        });

        let mailSent = true;
        if (projectSettings?.notifyEntryEdit !== false && window.CIQEmail?.sendEntryEdited) {
            // 宛先所有確認は send-email がサーバ側で行うため emailHash は送らない(P2-e5 案B)。
            mailSent = await sendParticipantActionEmail(CIQEmail.sendEntryEdited, {
                projectName: projectSettings?.projectName || projectId,
                entryNumber: String(result.entry?.entryNumber || myEntryData?.entryNumber || '').padStart(3, '0'),
                entryId: result.entry?.id || myEntryData?.id,
                familyName,
                firstName,
                senderName: (projectSettings?.projectName || projectId) + ' 実行委員会',
            }, 'エントリー内容の更新');
        }

        if (mailSent) showToast('エントリー内容を更新しました。', 'success');
        await loadHub();
    } catch (err) {
        setMsg('edit-msg', describeError(err, '保存できませんでした。時間をおいてもう一度お試しください。'), 'error');
    } finally {
        setBusy(btn, false, '変更を保存する');
    }
}

// ---------- 遅刻連絡 ----------

async function markLate() {
    const ok = await showConfirm('遅刻を運営へ連絡します。よろしいですか？', '遅刻を連絡する');
    if (!ok) return;

    const btn = el('late-btn');
    setBusy(btn, true, '送信中…');
    try {
        const result = await CIQSupabaseAPI.markLate(getParticipantActionPayload());

        let mailSent = true;
        if (projectSettings?.notifyLateNotice !== false && window.CIQEmail?.sendLateNotice) {
            mailSent = await sendParticipantActionEmail(CIQEmail.sendLateNotice, {
                projectName: projectSettings?.projectName || projectId,
                entryNumber: String(result.entry?.entryNumber || '').padStart(3, '0'),
                entryId: result.entry?.id,
                familyName: '',
                firstName: '',
                senderName: (projectSettings?.projectName || projectId) + ' 実行委員会',
            }, '遅刻連絡');
        }

        if (mailSent) showToast('遅刻の連絡を受け付けました。', 'success');
        await loadHub();
    } catch (err) {
        setMsg('late-msg', describeError(err, '遅刻の連絡を送信できませんでした。時間をおいてもう一度お試しください。'), 'error');
    } finally {
        setBusy(btn, false, '遅刻を連絡する');
    }
}

// ---------- キャンセル ----------

async function cancelEntry() {
    const ok = await showConfirm(
        'エントリーをキャンセルします。この操作は取り消せません。',
        'キャンセルを確定する',
    );
    if (!ok) return;

    const btn = el('cancel-btn');
    setBusy(btn, true, '処理中…');
    try {
        const result = await CIQSupabaseAPI.cancelEntry(getParticipantActionPayload());

        let mailSent = true;
        if (projectSettings?.notifyEntryCancel !== false && window.CIQEmail?.sendCancellation) {
            mailSent = await sendParticipantActionEmail(CIQEmail.sendCancellation, {
                projectName: projectSettings?.projectName || projectId,
                entryNumber: String(result.canceledEntry?.entryNumber || '').padStart(3, '0'),
                entryId: result.canceledEntry?.id,
                familyName: '',
                firstName: '',
                senderName: (projectSettings?.projectName || projectId) + ' 実行委員会',
            }, 'キャンセル');
        }

        if (mailSent) showToast('エントリーをキャンセルしました。', 'success');
        await loadHub();
    } catch (err) {
        setMsg('cancel-msg', describeError(err, 'キャンセルできませんでした。時間をおいてもう一度お試しください。'), 'error');
    } finally {
        setBusy(btn, false, 'エントリーをキャンセルする');
    }
}

// ---------- 成績照会 ----------

let shareBlob = null;
let shareProjectName = '';

async function viewResult() {
    const btn = el('view-result-btn');
    setBusy(btn, true, '確認中…');
    setMsg('result-msg', '', '');
    try {
        const disc = await CIQSupabaseAPI.discloseResult(getParticipantActionPayload());
        renderResult(disc);
        hideEl(btn);
    } catch (e) {
        // サーバーの理由(成績照会の対象外・期間外など)は日本語で返るので、そのまま見せる
        setMsg('result-msg', describeError(e, '成績を取得できませんでした。時間をおいてもう一度お試しください。'), 'error');
    } finally {
        setBusy(btn, false, '成績を表示する');
    }
}

function renderResult(disc) {
    showEl(el('result-view'));
    hideEl(el('result-lead'));
    generateShareCard(disc);
}

function getShareText() {
    const tag = '#' + shareProjectName.replace(/\s+/g, '');
    return `${tag} に参加しました！`;
}

// 共有用の画像(assets/share_card.jpg)に、順位・得点・前半の得点を書き込む。画像の外には同じ内容を重ねて出さない。
async function generateShareCard(disc) {
    shareProjectName = el('my-title').textContent || 'CIQ';
    const rank = disc.rankNumber ?? '-';
    const rankOrdinal = disc.rank || String(rank);   // 画像には序数(例: 5th)で書く
    const score = disc.score ?? '-';
    const firstHalf = disc.firstHalfScore ?? '-';
    const preview = el('share-preview');
    preview.textContent = '';
    try {
        shareBlob = await ShareCard.generate({ rank: rankOrdinal, score, firstHalfScore: firstHalf });
        const img = document.createElement('img');
        img.src = URL.createObjectURL(shareBlob);
        // 画像だけで成績を伝えるので、読み上げ用に同じ内容を添える
        img.alt = `成績：順位 ${rank}位、得点 ${score}点、前半 ${firstHalf}点`;
        img.className = 'share-preview-img';
        img.width = 1920;
        img.height = 1080;
        preview.appendChild(img);
        showEl(el('share-area'));
    } catch (e) {
        console.error('共有画像の生成に失敗:', e);
        // 画像を作れなくても、成績は文字で伝える
        const fallback = document.createElement('p');
        fallback.className = 'my-note';
        fallback.textContent = `順位 ${rank}位　得点 ${score}点　前半 ${firstHalf}点（共有用の画像を作れませんでした）`;
        preview.appendChild(fallback);
    }
}

function downloadShareBlob() {
    if (!shareBlob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(shareBlob);
    a.download = 'ciq_result.jpg';
    a.click();
}

async function shareResult() {
    if (!shareBlob) return;
    const file = new File([shareBlob], 'ciq_result.jpg', { type: 'image/jpeg' });
    const shareData = { text: getShareText(), files: [file] };
    if (navigator.share && navigator.canShare && navigator.canShare(shareData)) {
        try {
            await navigator.share(shareData);
            return;
        } catch (e) {
            if (e.name === 'AbortError') return;
        }
    }
    downloadShareBlob();
    navigator.clipboard.writeText(getShareText()).catch(() => {});
    showToast('画像を保存しました。テキストはコピー済みです。', 'success');
}

// ---------- イベント ----------

function setupEvents() {
    el('auth-card')?.addEventListener('submit', authenticate);
    el('forgot-btn')?.addEventListener('click', openReset);
    el('reset-back-btn')?.addEventListener('click', closeReset);
    el('reset-send-btn')?.addEventListener('click', () => sendResetCode(false));
    el('reset-resend-btn')?.addEventListener('click', () => sendResetCode(true));
    el('reset-verify-btn')?.addEventListener('click', verifyAndReset);
    el('qr-download-btn')?.addEventListener('click', downloadQr);
    el('open-edit-btn')?.addEventListener('click', openEdit);
    el('close-edit-btn')?.addEventListener('click', () => hideEl(el('edit-section')));
    el('edit-card')?.addEventListener('submit', saveEdit);
    el('name-reentry-form')?.addEventListener('submit', saveNameReentry);
    el('name-reentry-open-btn')?.addEventListener('click', () => {
        el('name-reentry-open-btn').hidden = true;
        el('name-reentry-form').hidden = false;
        el('n-family-name').focus();
    });
    el('late-btn')?.addEventListener('click', markLate);
    el('cancel-btn')?.addEventListener('click', cancelEntry);
    el('view-result-btn')?.addEventListener('click', viewResult);
    el('share-main-btn')?.addEventListener('click', shareResult);
    el('share-download-btn')?.addEventListener('click', downloadShareBlob);
    el('logout-btn')?.addEventListener('click', logout);
}

setupEvents();
setupResetBoxes();
init();
