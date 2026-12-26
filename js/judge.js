// judge.js - 問題一覧（Supabase）

const auth = requireAuth();
const { projectId, scorerName, scorerRole } = auth || {};
if (!auth) throw new Error('auth');

let totalQuestions = 100;
let requiredScorers = 3;
let currentMemberId = '';
let memberNameMap = {};
// 管理者が「空欄」のページから送った答案があるとき、最後の問題の後に「空欄」のカードを1つ足す(採点の枠は「問題数 + 1」番)
let hasBlankSlot = false;

function lastSlotNumber() {
    return totalQuestions + (hasBlankSlot ? 1 : 0);
}

function isBlankSlotNumber(q) {
    return q > totalQuestions;
}

function slotTitle(q) {
    return isBlankSlotNumber(q) ? '空欄' : `第${q}問`;
}

function slotCardLabel(q) {
    return isBlankSlotNumber(q) ? '空欄' : `${q}問`;
}

// 空欄の答案の有無が変わったら(答案の読み込みなど)、カードを並べ直す。取得できないときは、今のままにする
async function refreshBlankSlot() {
    const blanks = await CIQSupabaseAPI.listBlankSummary(projectId).catch(() => null);
    if (!blanks || hasBlankSlot === blanks.length > 0) return;
    hasBlankSlot = blanks.length > 0;
    renderQuestionCards();
}

function setRoleBadge(role) {
    const roleEl = document.getElementById('menu-scorer-role');
    roleEl.textContent = '';
    const badge = document.createElement('span');
    badge.className = role === 'admin' ? 'menu-role-badge admin' : 'menu-role-badge scorer';
    badge.textContent = role === 'admin' ? '管理者' : '採点者';
    roleEl.appendChild(badge);
}

function setStatus(statusEl, className, iconClass, text) {
    statusEl.className = `q-status ${className}`;
    statusEl.textContent = '';
    const icon = createIcon(iconClass);
    statusEl.append(icon, ` ${text}`);
}

function getQuestionGridColumns() {
    const grid = document.getElementById('q-grid');
    if (!grid) return 1;
    return Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length);
}

function focusQuestionCard(index) {
    const cards = Array.from(document.querySelectorAll('.q-card'));
    if (index < 0 || index >= cards.length) return;
    cards.forEach((card, cardIndex) => { card.tabIndex = cardIndex === index ? 0 : -1; });
    cards[index].focus({ preventScroll: true });
    cards[index].scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function handleQuestionCardKeydown(event, index, questionNumber) {
    if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        enterQ(questionNumber);
        return;
    }
    const columns = getQuestionGridColumns();
    const offsets = {
        ArrowRight: 1,
        ArrowLeft: -1,
        ArrowDown: columns,
        ArrowUp: -columns,
    };
    if (offsets[event.key] == null) return;
    event.preventDefault();
    focusQuestionCard(index + offsets[event.key]);
}

function setupJudgeEvents() {
    document.querySelectorAll('[data-toggle-menu]').forEach((el) => {
        el.addEventListener('click', toggleMenu);
    });
    document.querySelectorAll('[data-nav-target]').forEach((el) => {
        el.addEventListener('click', () => {
            location.href = el.dataset.navTarget;
        });
    });
    document.querySelectorAll('[data-open-page]').forEach((el) => {
        el.addEventListener('click', () => {
            window.open(`${el.dataset.openPage}?pid=${encodeURIComponent(projectId)}`, '_blank');
        });
    });
    document.querySelectorAll('[data-open-static]').forEach((el) => {
        el.addEventListener('click', () => window.open(el.dataset.openStatic, '_blank'));
    });
    document.getElementById('judge-logout-btn')?.addEventListener('click', logout);
    document.getElementById('judge-resume-btn')?.addEventListener('click', (event) => {
        const q = Number(event.currentTarget.dataset.resumeQ || 0);
        if (q > 0) enterQ(q);
    });
}

async function initializeApp() {
    const sessionData = await CIQSupabaseAPI.getSession();
    if (!sessionData?.user) {
        showToast('Googleログインが必要です。', 'error');
        setTimeout(() => location.href = 'index.html', 1200);
        return;
    }

    const project = await CIQSupabaseAPI.getProject(projectId);
    totalQuestions = project.question_count || 100;
    requiredScorers = project.required_scorers || 3;
    document.getElementById('project-title').textContent = project.name || '問題一覧';

    const members = await CIQSupabaseAPI.listProjectMembers(projectId).catch(() => []);
    memberNameMap = Object.fromEntries((members || []).map(member => [member.id, member.display_name || '採点者']));
    const ownMember = members.find(member => member.user_id === sessionData.user.id);
    currentMemberId = ownMember?.id || '';

    document.getElementById('menu-scorer-name').textContent = scorerName;
    setRoleBadge(scorerRole);

    if (scorerRole === 'admin') {
        document.getElementById('admin-menu-home')?.classList.remove('u-hidden');
        // 空欄の確認と、要確認の解決は、管理者だけ。採点者には出さない。
        document.getElementById('admin-menu-blank')?.classList.remove('u-hidden');
        document.getElementById('admin-menu-conflict')?.classList.remove('u-hidden');
    }

    renderQuestionCards();
    await refreshBlankSlot();
    await refreshGrid();
    startGridRefresh();
    document.addEventListener('visibilitychange', () => {
        // 画面を閉じている間は取りにいかない。戻ったらすぐ最新にする
        if (document.hidden) stopGridRefresh();
        else { refreshBlankSlot().then(refreshGrid); startGridRefresh(); }
    });
}

let gridRefreshTimer = null;
function startGridRefresh() {
    if (gridRefreshTimer || document.hidden) return;
    gridRefreshTimer = setInterval(refreshGrid, 3000);
}
function stopGridRefresh() {
    clearInterval(gridRefreshTimer);
    gridRefreshTimer = null;
}

function renderQuestionCards() {
    const qGrid = document.getElementById('q-grid');
    qGrid.textContent = '';
    for (let i = 1; i <= lastSlotNumber(); i++) {
        const card = document.createElement('div');
        card.className = 'q-card';
        card.id = `qcard-${i}`;
        card.setAttribute('role', 'gridcell');
        card.tabIndex = i === 1 ? 0 : -1;
        const qNum = document.createElement('div');
        qNum.className = 'q-num';
        qNum.textContent = slotCardLabel(i);
        const status = document.createElement('div');
        status.className = 'q-status status-open';
        status.id = `qstatus-${i}`;
        status.textContent = '未着手';
        card.append(qNum, status);
        card.addEventListener('click', () => enterQ(i));
        card.addEventListener('focus', () => {
            document.querySelectorAll('.q-card').forEach((item) => { item.tabIndex = item === card ? 0 : -1; });
        });
        card.addEventListener('keydown', (event) => handleQuestionCardKeydown(event, i - 1, i));
        qGrid.appendChild(card);
    }
}

async function refreshGrid() {
    try {
        const scorers = await CIQSupabaseAPI.listQuestionScorers(projectId);
        updateGrid(scorers || []);
    } catch (e) {
        console.warn('採点状況の更新に失敗:', e);
    }
}

function updateGrid(rows) {
    // 「次の一手」計算用
    let availableQ = 0;       // 入れる問題のうち最小問題番号
    let mineResumeQ = 0;      // 自分が担当していて未完了の最小問題番号
    let hasAnyMine = false;
    let openCount = 0;
    let inprogressCount = 0;
    let doneCount = 0;

    const rowsByQuestion = new Map();
    for (const row of rows) {
        const n = Number(row.question_number);
        if (!rowsByQuestion.has(n)) rowsByQuestion.set(n, []);
        rowsByQuestion.get(n).push(row);
    }

    for (let q = 1; q <= lastSlotNumber(); q++) {
        const qRows = rowsByQuestion.get(q) || [];
        const scorerIds = qRows.map(row => row.scorer_member_id);
        const completedIds = qRows.filter(row => row.completed_at).map(row => row.scorer_member_id);
        const isMine = currentMemberId && scorerIds.includes(currentMemberId);
        const myDone = isMine && completedIds.includes(currentMemberId);
        const isFull = scorerIds.length >= requiredScorers && !isMine;
        const allDone = scorerIds.length >= requiredScorers && completedIds.length >= requiredScorers;

        if (isMine) hasAnyMine = true;
        if (isMine && !myDone && !allDone && !mineResumeQ) mineResumeQ = q;
        if (!allDone && (!isFull || isMine) && !(isMine && myDone) && !availableQ) availableQ = q;
        if (allDone) doneCount++;
        else if (scorerIds.length > 0) inprogressCount++;
        else openCount++;

        const card = document.getElementById(`qcard-${q}`);
        const statusEl = document.getElementById(`qstatus-${q}`);
        if (!card || !statusEl) continue;

        card.className = 'q-card';
        if (isMine) card.classList.add('mine');
        if (isMine && !myDone && !allDone) card.classList.add('mine-active');
        if (isFull) card.classList.add('locked');
        if (allDone) card.classList.add('done');
        else if (scorerIds.length > 0) card.classList.add('inprogress');
        card.setAttribute('aria-disabled', isFull ? 'true' : 'false');

        if (allDone) {
            setStatus(statusEl, 'status-done', 'circle-check', '完了');
        } else if (scorerIds.length > 0) {
            setStatus(statusEl, 'status-inprogress', 'pen', `採点中 ${scorerIds.length}/${requiredScorers}`);
        } else {
            setStatus(statusEl, 'status-open', 'minus', '未着手');
        }
        card.setAttribute('aria-label', `${slotCardLabel(q)}、${statusEl.textContent.trim()}`);
    }

    updateResumeHero(mineResumeQ || availableQ, mineResumeQ, hasAnyMine);
    updateJudgeSummary({ openCount, inprogressCount, doneCount });
    latestSlotRows = rows || [];
    syncSlotButtons(latestSlotRows);
}

// ---- 採点中の枠の解放 ----
// 途中でやめた人がいても、その問題の枠は占有されたままで、他の人が入れず、確定も進まない。
// メンバーなら誰でも、まだ完了していない枠(自分の枠も他の人の枠も)を解放できる。
// 枠が多くても邪魔にならないよう、一覧はボードに置かず、「未完了の枠がある問題のカード」の「…」から、その問題の分だけ開く。
let latestSlotRows = [];

function slotOwnerLabel(memberId) {
    if (memberId && memberId === currentMemberId) return 'あなた';
    return memberNameMap[memberId] || '採点者';
}

function openSlotsOf(rows, questionNumber) {
    return (rows || [])
        .filter(row => Number(row.question_number) === questionNumber && !row.completed_at)
        .sort((a, b) => String(a.scorer_member_id).localeCompare(String(b.scorer_member_id)));
}

// 未完了の枠がある問題のカードに「…」を付ける。管理者は、全問に付く(管理者として開くため)。3秒ごとの更新で作り直さない
function syncSlotButtons(rows) {
    for (let q = 1; q <= lastSlotNumber(); q++) {
        const card = document.getElementById(`qcard-${q}`);
        if (!card) continue;
        const open = openSlotsOf(rows, q);
        let button = card.querySelector('.q-slot-btn');
        if (!open.length && (scorerRole !== 'admin' || isBlankSlotNumber(q))) {
            button?.remove();
            continue;
        }
        const label = open.length ? `${slotCardLabel(q)}の採点枠${open.length}件を見る` : `${q}問を管理者として開く`;
        if (!button) {
            button = document.createElement('button');
            button.type = 'button';
            button.className = 'q-slot-btn';
            button.appendChild(createIcon('ellipsis'));
            // カード自体のクリック・キー操作(問題に入る)に伝えない
            button.addEventListener('click', (event) => {
                event.stopPropagation();
                openSlotDialog(q, button);
            });
            button.addEventListener('keydown', (event) => event.stopPropagation());
            card.appendChild(button);
        }
        button.setAttribute('aria-label', label);
        button.title = label;
    }
}

function openSlotDialog(questionNumber, returnFocus) {
    const slots = openSlotsOf(latestSlotRows, questionNumber);
    // 「空欄」は問題ではないので、管理者として開くページはない(割れたものは、要確認に出る)
    const canOpenAsAdmin = scorerRole === 'admin' && !isBlankSlotNumber(questionNumber);
    if (!slots.length && !canOpenAsAdmin) return;

    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'confirm-dialog slot-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', slotCardLabel(questionNumber));
    dialog.tabIndex = -1;

    const title = document.createElement('div');
    title.className = 'confirm-message';
    title.textContent = slotTitle(questionNumber);
    const note = document.createElement('p');
    note.className = 'slot-panel-note';
    note.textContent = '採点を途中でやめた人の枠は、解放できます。解放すると、その人のこの問題での判定は消え、ほかの人が入れるようになります。';
    const list = document.createElement('ul');
    list.className = 'slot-list';

    const close = () => {
        overlay.remove();
        document.removeEventListener('keydown', onKeydown, true);
        if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    };
    const onKeydown = (event) => {
        if (event.key === 'Escape') {
            event.stopPropagation();
            close();
        }
    };

    slots.forEach((row) => {
        const li = document.createElement('li');
        li.className = 'slot-row';
        const text = document.createElement('span');
        text.className = 'slot-row-text';
        setInlineParts(text, [slotOwnerLabel(row.scorer_member_id), { text: '採点中', className: 'slot-row-state' }]);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn secondary slot-release-btn';
        button.textContent = '枠を解放';
        button.addEventListener('click', () => {
            // 解放の確認ダイアログを重ねるので、先にこの一覧を閉じる
            close();
            releaseSlot(row, button);
        });
        li.append(text, button);
        list.appendChild(li);
    });

    const actions = document.createElement('div');
    actions.className = 'confirm-actions';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btn secondary';
    closeBtn.textContent = '閉じる';
    closeBtn.addEventListener('click', close);
    if (canOpenAsAdmin) {
        // 全員の答案を並べて、確定を直接決め直す(要確認と同じカード)
        const openLink = document.createElement('a');
        openLink.className = 'btn';
        openLink.href = `conflict.html?q=${questionNumber}`;
        openLink.textContent = '管理者として開く';
        // 戻るボタンで戻ったとき(ページの復元)に、一覧が開いたまま残らないよう、移る前に閉じる
        openLink.addEventListener('click', close);
        actions.appendChild(openLink);
    }
    actions.appendChild(closeBtn);

    dialog.append(title);
    if (slots.length) dialog.append(note, list);
    dialog.append(actions);
    overlay.appendChild(dialog);
    overlay.addEventListener('click', (event) => {
        if (event.target === overlay) close();
    });
    document.addEventListener('keydown', onKeydown, true);
    document.body.appendChild(overlay);
    setTimeout(() => overlay.classList.add('is-visible'), 0);
    dialog.focus();
}

async function releaseSlot(row, button) {
    const q = Number(row.question_number);
    const owner = slotOwnerLabel(row.scorer_member_id);
    const subject = owner === 'あなた' ? 'あなた' : `${owner}さん`;
    const ok = await showConfirm(
        `${slotTitle(q)}の、${subject}の枠を解放します。${subject}のこの問題での判定は、すべて消えます。よろしいですか？`,
        '解放する',
    );
    if (!ok) return;
    button.disabled = true;
    try {
        await CIQSupabaseAPI.releaseQuestionScorer(projectId, q, row.scorer_member_id);
        showToast(`${slotTitle(q)}の枠を解放しました。`, 'success');
        await refreshGrid();
    } catch (e) {
        button.disabled = false;
        showToast(describeError(e, '枠を解放できませんでした。時間をおいてもう一度お試しください。'), 'error');
        refreshGrid();
    }
}

// 「続きから採点する」ヒーロー — 入れる最若番の問題へ常に案内する
function updateResumeHero(resumeQ, mineResumeQ = 0, hasAnyMine = false) {
    const hero = document.getElementById('judge-resume');
    const btn = document.getElementById('judge-resume-btn');
    if (!hero || !btn) return;
    if (resumeQ > 0) {
        // 説明の文は置かず、ボタンに、どの問題から始まるかを書く
        btn.dataset.resumeQ = String(resumeQ);
        btn.disabled = false;
        btn.textContent = '';
        btn.append(`${slotTitle(resumeQ)}から${hasAnyMine ? '採点を再開' : '採点を開始'} `, createIcon('arrow-right'));
        hero.classList.remove('u-hidden');
    } else {
        delete btn.dataset.resumeQ;
        btn.disabled = true;
        btn.textContent = '採点できる問題なし';
        hero.classList.remove('u-hidden');
    }
}

function updateJudgeSummary({ openCount, inprogressCount, doneCount }) {
    const summary = document.getElementById('judge-summary');
    if (!summary) return;
    setInlineParts(summary, [
        { text: `未着手 ${openCount}`, className: 'summary-open' },
        { text: `採点中 ${inprogressCount}`, className: 'summary-inprogress' },
        { text: `完了 ${doneCount}`, className: 'summary-done' },
    ]);
}

function enterQ(q) {
    const card = document.getElementById(`qcard-${q}`);
    if (card?.classList.contains('locked')) return;
    if (isBlankSlotNumber(q)) {
        location.href = 'question.html?blank';
        return;
    }
    localStorage.setItem('current_q', q);
    location.href = 'question.html';
}

setupJudgeEvents();
initializeApp().catch(error => {
    console.error(error);
    showToast(describeError(error, '問題一覧を読み込めませんでした。'), 'error');
});
