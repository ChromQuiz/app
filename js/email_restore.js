// email_restore.js — Brevo の送信記録(書き出したファイル)から、エントリーごとのメールアドレスを拾う。
//
// 送信記録の列: st_text(状態)・ts(日時)・sub(件名)・frm(差出人)・email(宛先)・tag・mid(メッセージID)・link。
// mid は、サーバーの送信記録(email_events.provider_message_id)と同じ値なので、
// 件名の受付番号ではなく mid でエントリーと結びつける。
// ファイルはこのブラウザの中だけで読み、メールアドレスはどこにも送らない
// (サーバーには、照合と、大会の鍵で暗号化した値だけを送る)。

(function initEmailRestore(root) {
    // 区切り文字(タブ・セミコロン・カンマ)は1行目から決める。引用符で囲んだ値の中の区切り文字・改行・"" に対応する。
    function parseDelimited(text) {
        const source = String(text ?? '').replace(/^\uFEFF/, '');
        const firstLine = source.split(/\r?\n/, 1)[0] || '';
        const delimiter = ['\t', ';', ','].reduce((best, d) => (firstLine.split(d).length > firstLine.split(best).length ? d : best), ',');
        const rows = [];
        let row = [];
        let field = '';
        let quoted = false;
        for (let i = 0; i < source.length; i += 1) {
            const c = source[i];
            if (quoted) {
                if (c === '"') {
                    if (source[i + 1] === '"') { field += '"'; i += 1; } else { quoted = false; }
                } else {
                    field += c;
                }
            } else if (c === '"' && field === '') {
                quoted = true;
            } else if (c === delimiter) {
                row.push(field); field = '';
            } else if (c === '\n' || c === '\r') {
                if (c === '\r' && source[i + 1] === '\n') i += 1;
                row.push(field); field = '';
                rows.push(row); row = [];
            } else {
                field += c;
            }
        }
        if (field !== '' || row.length) { row.push(field); rows.push(row); }
        const nonEmpty = rows.filter(r => r.some(v => v.trim() !== ''));
        if (!nonEmpty.length) return [];
        const header = nonEmpty[0].map(h => h.trim().toLowerCase());
        return nonEmpty.slice(1).map(values => Object.fromEntries(header.map((h, i) => [h, (values[i] ?? '').trim()])));
    }

    function normalizeMessageId(value) {
        const v = String(value ?? '').trim();
        if (!v) return '';
        return (v.startsWith('<') ? v : `<${v}>`).replace(/>?$/, '>').toLowerCase();
    }

    // logRows: parseDelimited の結果。emailEvents: [{ provider_message_id, entry_id, created_at }]
    // 戻り値: Map(entryId → { email, sentAt })。同じエントリーに複数あるときは、いちばん新しい送信のアドレス。
    function buildRestoreCandidates(logRows, emailEvents) {
        const eventByMid = new Map();
        for (const event of emailEvents || []) {
            if (!event?.entry_id || !event?.provider_message_id) continue;
            eventByMid.set(normalizeMessageId(event.provider_message_id), event);
        }
        const candidates = new Map();
        for (const row of logRows || []) {
            const email = String(row.email ?? '').normalize('NFKC').trim().toLowerCase();
            const event = eventByMid.get(normalizeMessageId(row.mid));
            if (!email || !event) continue;
            const sentAt = Date.parse(event.created_at) || 0;
            const current = candidates.get(event.entry_id);
            if (!current || sentAt > current.sentAt) candidates.set(event.entry_id, { email, sentAt });
        }
        return candidates;
    }

    // 戻す行の中身。氏名・カナは空(入れ直してもらう)。公開項目は、今の列の値を入れる。
    function buildRestoredPii(entry, email) {
        return {
            email,
            familyName: '',
            firstName: '',
            familyNameKana: '',
            firstNameKana: '',
            affiliation: entry.affiliation ?? '',
            grade: entry.grade ?? '',
            entryName: entry.entry_name ?? entry.entryName ?? '',
            isChubu: Boolean(entry.is_chubu ?? entry.isChubu),
            message: entry.message ?? '',
            inquiry: entry.inquiry ?? '',
        };
    }

    // 氏名・カナの入れ直しの状態(管理画面のバッジ)。'waiting' / 'done' / null(関係のない行)
    // キャンセル済みの行は数えない。サーバーの判定(name_reentry.ts)と同じ条件。
    function nameReentryStatus(state, entryStatus) {
        if (!state || entryStatus === 'canceled') return null;
        const required = state.pii_names_missing === true
            || Number(state.pii_key_version ?? 0) < Number(state.project_pii_key_version ?? 1);
        if (required) return 'waiting';
        return state.pii_reentered_at ? 'done' : null;
    }

    function summarizeNameReentry(states, entries) {
        const statusById = new Map((entries || []).map(e => [e.id, e.status]));
        const counts = { waiting: 0, done: 0 };
        for (const state of states || []) {
            if (!statusById.has(state.entry_id)) continue;
            const result = nameReentryStatus(state, statusById.get(state.entry_id));
            if (result) counts[result] += 1;
        }
        return counts;
    }

    const api = { parseDelimited, normalizeMessageId, buildRestoreCandidates, buildRestoredPii, nameReentryStatus, summarizeNameReentry };
    root.CIQEmailRestore = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
