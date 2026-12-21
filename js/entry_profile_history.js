// entry_profile_history.js — エントリーの公開項目の変更履歴（entry_profile_history）を、運営画面で見せる形にまとめる。
//
// 運営が直せるのは 4 項目（エントリーネーム・所属・学年・意気込み）。直しても、元の入力は消えない:
//   DB のトリガーが、変わるたびに「変更前・変更後・誰が」を記録する（書き換え・削除はできない）。
//   元の入力 = その項目の、いちばん古い記録の変更前の値。記録が無ければ、今の値が元の入力のまま。
//   一覧の「元：…」は、運営が直したときだけ出す（参加者が自分で変えた値は、そのまま参加者の入力として扱う）。
// ここは DOM に触れない（テストできるように、計算だけ）。
(function (root) {
    'use strict';

    const FIELDS = [
        { key: 'entryName', column: 'entry_name', label: 'エントリーネーム', max: 20, required: true },
        { key: 'affiliation', column: 'affiliation', label: '所属教育機関', max: 20, required: true },
        { key: 'grade', column: 'grade', label: '学年', max: 10, required: true },
        { key: 'message', column: 'message', label: '意気込み', max: 100, required: false },
    ];

    const GRADES = ['１年', '２年', '３年', '４年', '５年', '６年', '非公開'];

    const ACTOR_LABELS = { staff: '運営', participant: '参加者', system: 'システム' };

    function length(value) {
        return [...String(value ?? '')].length;
    }

    function clean(value) {
        return String(value ?? '').trim();
    }

    // rows: listEntryProfileHistory の結果（古い順）。
    // 返り値: Map(entryId → { [column]: { original, lastActor, changes: [row...] } })
    function summarize(rows) {
        const byEntry = new Map();
        const sorted = [...(rows || [])].sort((a, b) => Number(a.id) - Number(b.id));
        for (const row of sorted) {
            if (!row?.entry_id || !row.field) continue;
            if (!byEntry.has(row.entry_id)) byEntry.set(row.entry_id, {});
            const fields = byEntry.get(row.entry_id);
            if (!fields[row.field]) {
                fields[row.field] = { original: row.old_value ?? null, lastActor: null, changes: [] };
            }
            fields[row.field].changes.push(row);
            fields[row.field].lastActor = row.actor_kind || null;
        }
        return byEntry;
    }

    // 一覧のセルに「元：…」を添えるか。運営が直したときだけ出し、「元」は参加者が最後に入力した値にする。
    // 運営が直したあとに参加者が自分で書き直したら、参加者の値を優先して出さない。
    // 直したあと元に戻した（今の値が参加者の値と同じ）ときも出さない。
    function originalNote(summary, column, currentValue) {
        const info = summary?.[column];
        if (!info) return '';
        let participantValue = info.original ?? '';
        let staffEdited = false;
        for (const row of info.changes || []) {
            if (row.actor_kind === 'staff') {
                staffEdited = true;
            } else {
                participantValue = row.new_value ?? '';
                staffEdited = false;
            }
        }
        if (!staffEdited || clean(participantValue) === clean(currentValue)) return '';
        return clean(participantValue) ? `元：${participantValue}` : '元：（空欄）';
    }

    function hasStaffEdit(summary) {
        return Object.values(summary || {}).some(info => info.changes.some(row => row.actor_kind === 'staff'));
    }

    // 編集ダイアログの入力を確かめる。問題があれば日本語の文、なければ ''。
    // サーバー（admin_update_entry_profile）も同じことを確かめる。ここは、送る前に分かりやすく伝えるため。
    function validate(values, currentGrade) {
        for (const field of FIELDS) {
            const value = clean(values?.[field.key]);
            if (field.required && !value) return `${field.label}を入力してください。`;
            if (length(value) > field.max) return `${field.label}は${field.max}文字以内で入力してください。`;
        }
        const grade = clean(values?.grade);
        if (grade !== clean(currentGrade) && !GRADES.includes(grade)) return '学年は選択肢から選んでください。';
        return '';
    }

    function changedFields(values, current) {
        return FIELDS.filter(field => clean(values?.[field.key]) !== clean(current?.[field.column])).map(field => field.key);
    }

    function formatTime(iso) {
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return '';
        const pad = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    // 1 件の記録を、表示用の部品に（時刻・誰が・項目・変更前 → 変更後）
    function describeChange(row) {
        const field = FIELDS.find(f => f.column === row.field);
        return {
            time: formatTime(row.created_at),
            actor: ACTOR_LABELS[row.actor_kind] || '不明',
            label: field ? field.label : row.field,
            from: row.old_value ? row.old_value : '（空欄）',
            to: row.new_value ? row.new_value : '（空欄）',
        };
    }

    const api = { FIELDS, GRADES, summarize, originalNote, hasStaffEdit, validate, changedFields, describeChange, formatTime };
    root.CIQEntryProfileHistory = api;
    if (typeof window !== 'undefined') window.CIQEntryProfileHistory = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
