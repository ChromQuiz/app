// blank.js - 「空欄」のページ(管理者だけ)
// 読み込みで空欄と判定された答案を全部並べ、書いてあるものを選んで弾く。正解・不正解は、ここでは付けない。
// 問題ごとに決めると、選んだ答案は最後の問題の後の「空欄」のカード(採点者が採点)へ送られ、残りは × で確定する。

const auth = requireAuth({ requireAdmin: true });
if (!auth) throw new Error('auth');
const { projectId } = auth;

const IMAGE_CROP_CONCURRENCY = 12;
let rows = [];
let selectedIndex = 0;
let isSaving = false;
let imageFlushTimer = null;
const writtenKeys = new Set();     // 「書いてある」と選んだ答案(まだ保存していない)
const imageQueue = new Map();
const imageUrls = new Map();       // 取得済みの画像。空文字は「画像がありません」

const rowKey = row => `${row.q}:${row.entryId}`;
const sectionsEl = document.getElementById('blank-sections');

function groupByQuestion(list) {
    const groups = new Map();
    list.forEach((row) => {
        if (!groups.has(row.q)) groups.set(row.q, []);
        groups.get(row.q).push(row);
    });
    return groups;
}

// 1つの問題で、保存する内容。未確認の答案と、いったん × にしたあとで「書いてある」と選び直した答案が対象
function planReview(questionRows, written) {
    const pending = questionRows.filter(row => row.isBlank === null);
    return {
        writtenIds: questionRows.filter(row => row.isBlank !== false && written.has(rowKey(row))).map(row => row.entryId),
        blankIds: pending.filter(row => !written.has(rowKey(row))).map(row => row.entryId),
    };
}

function reviewButtonLabel({ writtenIds, blankIds }) {
    if (!writtenIds.length) return blankIds.length ? `${blankIds.length}件すべてを×にする` : '確認済み';
    return blankIds.length
        ? `${writtenIds.length}件を採点に送り、残り${blankIds.length}件を×にする`
        : `${writtenIds.length}件を採点に送る`;
}

function cardStateLabel(row) {
    if (row.isBlank === false) return '送信済み';
    if (writtenKeys.has(rowKey(row))) return '書いてある';
    return row.isBlank ? '×' : '空欄';
}

function setMessage(message, icon) {
    sectionsEl.textContent = '';
    const el = document.createElement('div');
    el.className = 'loading-state grid-message';
    el.append(createIcon(icon), ' ', message);
    sectionsEl.appendChild(el);
}

function updateCounter() {
    const groups = [...groupByQuestion(rows).values()];
    const done = groups.filter(list => list.every(row => row.isBlank !== null)).length;
    const counter = document.getElementById('counter');
    counter.textContent = `${done} / ${groups.length} 問`;
    counter.className = `counter ${done === groups.length ? 'all-clear' : 'has-conflicts'}`;
}

function getCards() {
    return Array.from(sectionsEl.querySelectorAll('.blank-card'));
}

function updateCard(card) {
    const row = card._ciqRow;
    const isWritten = row.isBlank !== false && writtenKeys.has(rowKey(row));
    const isSelected = rows[selectedIndex] === row;
    card.classList.toggle('is-written', isWritten);
    card.classList.toggle('resolved', row.isBlank !== null && !isWritten);
    card.classList.toggle('wrong', row.isBlank === true && !isWritten);
    card.classList.toggle('selected', isSelected);
    card.setAttribute('aria-selected', isSelected ? 'true' : 'false');
    card.setAttribute('aria-label', `${row.displayName} ${row.q}問 ${cardStateLabel(row)}`);
    card.tabIndex = isSelected ? 0 : -1;
    card.querySelector('.blank-card-state').textContent = cardStateLabel(row);
}

function updateSection(questionNumber) {
    const section = document.getElementById(`blank-section-${questionNumber}`);
    if (!section) return;
    section.querySelectorAll('.blank-card').forEach(updateCard);
    const plan = planReview(rows.filter(row => row.q === questionNumber), writtenKeys);
    const button = section.querySelector('.blank-section-btn');
    button.textContent = reviewButtonLabel(plan);
    button.disabled = isSaving || !(plan.writtenIds.length + plan.blankIds.length);
    updateActionBar();
}

// 下に固定したボタン(スマートフォン)。いま選んでいる答案と、その問題を対象にする
function updateActionBar() {
    const row = rows[selectedIndex];
    document.getElementById('blank-action-bar').classList.toggle('u-hidden', !row);
    if (!row) return;
    const isWritten = writtenKeys.has(rowKey(row));
    document.getElementById('blank-empty-btn').setAttribute('aria-pressed', String(row.isBlank !== false && !isWritten));
    document.getElementById('blank-written-btn').setAttribute('aria-pressed', String(row.isBlank === false || isWritten));
    const plan = planReview(rows.filter(item => item.q === row.q), writtenKeys);
    const button = document.getElementById('blank-decide-btn');
    button.textContent = `第${row.q}問: ${reviewButtonLabel(plan)}`;
    button.disabled = isSaving || !(plan.writtenIds.length + plan.blankIds.length);
}

function createCard(row, index) {
    const card = document.createElement('div');
    card.className = 'answer-card conflict-card blank-card';
    card.setAttribute('role', 'gridcell');
    card._ciqRow = row;

    const image = document.createElement('div');
    image.className = 'img-expired';
    image.append(createIcon('clock'), ' 画像を読み込み中');
    card.appendChild(image);

    const info = document.createElement('div');
    info.className = 'conflict-review-row';
    const model = document.createElement('span');
    model.className = 'conflict-review-answer';
    model.textContent = row.modelAnswer || '未入力';
    if (row.modelAltAnswers.length) {
        const alts = document.createElement('span');
        alts.className = 'conflict-review-alts';
        alts.textContent = ` / ${row.modelAltAnswers.join(' / ')}`;
        model.appendChild(alts);
    }
    const state = document.createElement('span');
    state.className = 'blank-card-state';
    info.append(model, state);
    card.appendChild(info);

    card.addEventListener('click', () => {
        selectCard(index, { focus: true });
        toggleWritten(row);
    });
    card.addEventListener('focus', () => selectCard(index));
    bindPreviewGesture(card, () => showPreview(projectId, row.entryNumber));
    return card;
}

function render() {
    if (!rows.length) {
        setMessage('空欄の答案はありません', 'inbox');
        document.getElementById('counter').textContent = '0問';
        return;
    }
    const fragment = document.createDocumentFragment();
    let index = 0;
    groupByQuestion(rows).forEach((questionRows, questionNumber) => {
        const section = document.createElement('section');
        section.className = 'conflict-section';
        section.id = `blank-section-${questionNumber}`;
        const title = document.createElement('h2');
        title.className = 'conflict-section-title';
        title.textContent = `第${questionNumber}問`;
        const grid = document.createElement('div');
        grid.className = 'answer-grid conflict-grid';
        grid.setAttribute('role', 'grid');
        grid.setAttribute('aria-label', `第${questionNumber}問の空欄`);
        questionRows.forEach((row) => { grid.appendChild(createCard(row, index++)); });
        const actions = document.createElement('div');
        actions.className = 'blank-section-actions';
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn blank-section-btn';
        button.addEventListener('click', () => saveQuestion(questionNumber));
        actions.appendChild(button);
        section.append(title, grid, actions);
        fragment.appendChild(section);
    });
    sectionsEl.textContent = '';
    sectionsEl.appendChild(fragment);
    groupByQuestion(rows).forEach((_, questionNumber) => updateSection(questionNumber));
    updateCounter();
    getCards().forEach(observeImage);
}

function toggleWritten(row) {
    setWritten(row, !writtenKeys.has(rowKey(row)));
}

function setWritten(row, isWritten) {
    if (isSaving) return;
    if (row.isBlank === false) {
        showToast('採点に送った答案は、空欄に戻せません。書いていなければ、採点で不正解を付けてください。', 'info', 6000);
        return;
    }
    if (isWritten) writtenKeys.add(rowKey(row));
    else writtenKeys.delete(rowKey(row));
    updateSection(row.q);
}

// 下のボタンで見分けたら、同じ問題の次の答案へ移る。最後の答案では、決めるボタンを押せるよう、そのまま残る
function judgeSelected(isWritten) {
    const row = rows[selectedIndex];
    if (!row || isSaving) return;
    setWritten(row, isWritten);
    if (rows[selectedIndex + 1]?.q === row.q) selectCard(selectedIndex + 1);
}

async function saveQuestion(questionNumber) {
    if (isSaving) return;
    const questionRows = rows.filter(row => row.q === questionNumber);
    const plan = planReview(questionRows, writtenKeys);
    if (!plan.writtenIds.length && !plan.blankIds.length) return;
    isSaving = true;
    updateSection(questionNumber);
    try {
        const saved = await CIQSupabaseAPI.reviewBlanks(projectId, questionNumber, plan.writtenIds, plan.blankIds);
        questionRows.forEach((row) => {
            if (plan.writtenIds.includes(row.entryId)) row.isBlank = false;
            else if (plan.blankIds.includes(row.entryId)) row.isBlank = true;
            writtenKeys.delete(rowKey(row));
        });
        if (saved.sentCount !== plan.writtenIds.length || saved.blankCount !== plan.blankIds.length) {
            // ほかの管理者が先に決めた、または答案が読み込み直されている。サーバーの内容に合わせる
            await load();
        }
        selectNextPending(questionNumber);
    } catch (error) {
        showToast(describeError(error, '保存できませんでした。'), 'error');
    } finally {
        isSaving = false;
        updateSection(questionNumber);
        updateCounter();
    }
}

// 決めた問題の次の、未確認の答案へ移る。なければ前に残したものへ戻る
function selectNextPending(questionNumber) {
    const isPending = row => row.isBlank === null;
    let index = rows.findIndex(row => isPending(row) && row.q > questionNumber);
    if (index < 0) index = rows.findIndex(isPending);
    if (index >= 0) selectCard(index, { focus: true, section: true });
}

function selectCard(index, options = {}) {
    if (index < 0 || index >= rows.length) return;
    const cards = getCards();
    const previous = cards[selectedIndex];
    selectedIndex = index;
    if (previous) updateCard(previous);
    const card = cards[index];
    if (!card) return;
    updateCard(card);
    updateActionBar();
    if (options.focus && document.activeElement !== card) card.focus({ preventScroll: true });
    scrollIntoReview(options.section ? card.closest('section') : card, options.section);
}

function scrollIntoReview(element, alignTop) {
    const topLimit = document.querySelector('.fixed-header').getBoundingClientRect().bottom + 16;
    const bottomLimit = [...document.querySelectorAll('.kbd-hint, .action-bar')]
        .map(el => el.getBoundingClientRect())
        .reduce((limit, rect) => (rect.height ? Math.min(limit, rect.top) : limit), window.innerHeight) - 16;
    const rect = element.getBoundingClientRect();
    if (alignTop || rect.top < topLimit) window.scrollBy({ top: rect.top - topLimit, behavior: 'auto' });
    else if (rect.bottom > bottomLimit) window.scrollBy({ top: rect.bottom - bottomLimit, behavior: 'auto' });
}

// ---- 解答欄の画像: 見えそうになったカードから、まとめて取る ----
const imageObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        imageObserver.unobserve(entry.target);
        imageQueue.set(rowKey(entry.target._ciqRow), entry.target);
    });
    if (imageQueue.size && !imageFlushTimer) imageFlushTimer = setTimeout(flushImages, 40);
}, { rootMargin: '600px 0px' });

function observeImage(card) {
    if (imageUrls.has(rowKey(card._ciqRow))) showImage(card);
    else imageObserver.observe(card);
}

async function flushImages() {
    imageFlushTimer = null;
    const cards = Array.from(imageQueue.values());
    imageQueue.clear();
    const requests = cards.map(({ _ciqRow: row }) => ({ ...row, key: rowKey(row), questionNumber: row.q }));
    const cellUrls = await CIQSupabaseAPI.getAnswerCellUrls(projectId, requests.filter(r => r.cellStatus === 'ready')).catch(() => ({}));
    const needsCrop = requests.filter(r => !cellUrls[r.key] && r.storagePath && r.cellRegion);
    const pageUrls = await CIQSupabaseAPI.getAnswerPageUrls(projectId, needsCrop).catch(() => ({}));
    const cropped = {};
    let next = 0;
    await Promise.all(Array.from({ length: IMAGE_CROP_CONCURRENCY }, async () => {
        while (next < needsCrop.length) {
            const request = needsCrop[next++];
            cropped[request.key] = pageUrls[request.key]
                ? await CIQSupabaseAPI.cropImageRegion(pageUrls[request.key], request.cellRegion, request.pageWidth).catch(() => '')
                : '';
        }
    }));
    cards.forEach((card) => {
        const key = rowKey(card._ciqRow);
        imageUrls.set(key, cellUrls[key] || cropped[key] || '');
        showImage(card);
    });
}

function showImage(card) {
    const slot = card.querySelector('.img-expired');
    if (!slot) return;
    const row = card._ciqRow;
    const showMissing = (el) => {
        const missing = document.createElement('div');
        missing.className = 'img-expired';
        missing.append(createIcon('clock'), ' 画像がありません');
        el.replaceWith(missing);
    };
    const url = imageUrls.get(rowKey(row));
    if (!url) {
        showMissing(slot);
        return;
    }
    const image = document.createElement('img');
    image.alt = `${row.displayName} ${row.q}問`;
    image.decoding = 'async';
    image.addEventListener('error', () => {
        if (row.cellStatus !== 'ready') {
            showMissing(image);
            return;
        }
        // 小さい画像が壊れているときは、答案のページから切り出し直す
        CIQSupabaseAPI.markAnswerCellFailed(projectId, row.entryId, row.q);
        row.cellStatus = null;
        imageUrls.delete(rowKey(row));
        const waiting = document.createElement('div');
        waiting.className = 'img-expired';
        waiting.append(createIcon('clock'), ' 画像を読み込み中');
        image.replaceWith(waiting);
        imageObserver.observe(card);
    }, { once: true });
    image.src = url;
    slot.replaceWith(image);
}

async function load() {
    rows = await CIQSupabaseAPI.listBlankReviews(projectId);
    CIQSupabaseAPI.enqueueAnswerCellGeneration(projectId, rows.map(row => ({ ...row, questionNumber: row.q })));
    selectedIndex = Math.max(0, rows.findIndex(row => row.isBlank === null));
    render();
}

async function init() {
    try {
        await load();
        if (selectedIndex > 0) selectCard(selectedIndex, { section: true });
    } catch (error) {
        setMessage(describeError(error, '空欄の答案を読み込めませんでした'), 'triangle-exclamation');
        document.getElementById('counter').textContent = '読み込み失敗';
    }
}

document.addEventListener('keydown', (event) => {
    if (!rows.length || event.defaultPrevented) return;
    const active = document.activeElement;
    if (event.key === 'Enter' || event.key === ' ') {
        // ボタンや戻るにフォーカスがあるときは、そちらの操作を優先する
        if (active && active !== document.body && !active.closest('.blank-card')) return;
        event.preventDefault();
        if (!event.repeat) toggleWritten(rows[selectedIndex]);
        return;
    }
    const columns = () => {
        const grid = getCards()[selectedIndex]?.parentElement;
        return grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 1;
    };
    const steps = { ArrowRight: () => 1, ArrowLeft: () => -1, ArrowDown: columns, ArrowUp: () => -columns() };
    if (!steps[event.key]) return;
    event.preventDefault();
    selectCard(Math.min(rows.length - 1, Math.max(0, selectedIndex + steps[event.key]())), { focus: true });
});

document.getElementById('blank-empty-btn').addEventListener('click', () => judgeSelected(false));
document.getElementById('blank-written-btn').addEventListener('click', () => judgeSelected(true));
document.getElementById('blank-decide-btn').addEventListener('click', () => {
    if (rows[selectedIndex]) saveQuestion(rows[selectedIndex].q);
});
document.getElementById('blank-back-btn').addEventListener('click', () => navigateBack(opsBackTarget()));

init();
