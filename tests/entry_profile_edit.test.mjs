// 運営がエントリーの公開項目（エントリーネーム・所属・学年・意気込み）を直す機能。
// - 元の入力は、消せない変更履歴（entry_profile_history）に残る（DB の挙動は supabase/tests/db_behavior.sql の DB-30）
// - 参加者があとで編集したとき: 運営が直した欄に触っていなければ、運営の修正はそのまま。書き換えたら、参加者の値を優先する
// - 運営の画面: 直した値を出し、元の入力と履歴を見せる

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createFakeDb, loadFunction } from './helpers/edge_harness.mjs';
import { mergeParticipantProfile, STAFF_EDITABLE_FIELDS } from '../supabase/functions/_shared/entry_profile.ts';

const ROOT = resolve(import.meta.dirname, '..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');

function loadHistoryHelper() {
  const src = read('js/entry_profile_history.js');
  const module = { exports: {} };
  return new Function('module', 'exports', 'globalThis', src + '; return module.exports;')(module, module.exports, {});
}
const H = loadHistoryHelper();

describe('mergeParticipantProfile（参加者の編集で、運営の修正を守る）', () => {
  const current = { entryName: 'やま', affiliation: '開成高', grade: '２年', message: 'がんばる' };

  it('運営が直せる項目は 4 つ（DB の関数と同じ）', () => {
    expect([...STAFF_EDITABLE_FIELDS]).toEqual(['entryName', 'affiliation', 'grade', 'message']);
  });

  it('開いたときから触っていない欄は、今の値（運営が直した値）を残す。書き換えた欄だけ参加者の値になる', () => {
    const base = { entryName: 'やま', affiliation: '開成高等学校', grade: '２年', message: 'がんばる' };
    const submitted = { entryName: 'やまだ', affiliation: '開成高等学校', grade: '２年', message: 'がんばる' };
    // 参加者がフォームを開いたあとに、運営が「開成高」に直した。参加者は所属に触っていない
    expect(mergeParticipantProfile(current, submitted, base)).toEqual({ entryName: 'やまだ', affiliation: '開成高', grade: '２年', message: 'がんばる' });
  });

  it('運営が直した欄を参加者が書き換えたら、参加者の値を優先する', () => {
    const base = { ...current };
    expect(mergeParticipantProfile(current, { ...current, affiliation: '開成高等学校' }, base).affiliation).toBe('開成高等学校');
  });

  it('前後の空白は無視して比べる。空にした欄は null', () => {
    const base = { ...current };
    expect(mergeParticipantProfile(current, { ...current, affiliation: ' 開成高 ', message: '' }, base)).toEqual({ ...current, message: null });
  });

  it('base が無い（古い画面からの送信）ときは、これまでどおり送ってきた値を使う', () => {
    expect(mergeParticipantProfile(current, { entryName: 'x', affiliation: 'y', grade: '１年', message: '' }, null))
      .toEqual({ entryName: 'x', affiliation: 'y', grade: '１年', message: null });
  });
});

describe('edit-entry（参加者の編集）と運営の修正', () => {
  const PROJECT = 'ciq9';
  const sha = (s) => createHash('sha256').update(s).digest('hex');
  const ID = '11111111-1111-4111-8111-111111111111';
  const creds = { projectId: PROJECT, emailHash: sha('taro@example.com'), disclosurePasswordHash: sha('Abc12345') };

  async function setup(entry) {
    const db = createFakeDb({
      projects: [{ id: PROJECT, name: 'CIQ', entry_open: true, period_start: '2000-01-01T00:00:00Z', period_end: null, rsa_public_key: { kty: 'RSA', n: 'PUBN', e: 'AQAB' } }],
      entries: [],
      participant_auth_events: [],
    });
    const call = await loadFunction('edit-entry', { db });
    const { pepperHash } = await import('../supabase/functions/_shared/participant_hash.ts');
    db.tables.entries.push({
      id: ID, project_id: PROJECT, entry_number: 7, status: 'registered', checked_in: false, is_chubu: false, inquiry: '',
      email_hash_v2: await pepperHash(creds.emailHash), disclosure_password_hash_v2: await pepperHash(creds.disclosurePasswordHash),
      ...entry,
    });
    return { db, call };
  }

  // 運営が「開成高等学校」を「開成高」に直したあとの状態
  const staffFixed = { entry_name: 'やま', affiliation: '開成高', grade: '２年', message: 'がんばる' };

  it('参加者が別の欄（意気込み）だけ変えたときは、運営の修正はそのまま', async () => {
    const { db, call } = await setup(staffFixed);
    const r = await call({
      ...creds,
      publicKeyN: 'PUBN',
      encryptedPii: 'x'.repeat(100),
      baseProfile: { entryName: 'やま', affiliation: '開成高', grade: '２年', message: 'がんばる' },
      publicProfile: { entryName: 'やま', affiliation: '開成高', grade: '２年', message: '優勝します', inquiry: '', isChubu: false },
    });
    expect(r.status).toBe(200);
    expect(db.tables.entries[0]).toMatchObject({ affiliation: '開成高', message: '優勝します' });
  });

  it('参加者がフォームを開いたあとに運営が直しても、触っていない欄は古い値で上書きしない', async () => {
    const { db, call } = await setup(staffFixed);
    await call({
      ...creds,
      publicKeyN: 'PUBN',
      encryptedPii: 'x'.repeat(100),
      baseProfile: { entryName: 'やま', affiliation: '開成高等学校', grade: '２年', message: 'がんばる' },
      publicProfile: { entryName: 'やま', affiliation: '開成高等学校', grade: '３年', message: 'がんばる', inquiry: '', isChubu: false },
    });
    expect(db.tables.entries[0]).toMatchObject({ affiliation: '開成高', grade: '３年' });
  });

  it('参加者が、運営の直した欄を書き換えたときは、参加者の値を優先する', async () => {
    const { db, call } = await setup(staffFixed);
    await call({
      ...creds,
      publicKeyN: 'PUBN',
      encryptedPii: 'x'.repeat(100),
      baseProfile: { entryName: 'やま', affiliation: '開成高', grade: '２年', message: 'がんばる' },
      publicProfile: { entryName: 'やま', affiliation: '開成中', grade: '２年', message: 'がんばる', inquiry: '', isChubu: false },
    });
    expect(db.tables.entries[0].affiliation).toBe('開成中');
  });

  it('マイページは、フォームを開いたときの値を baseProfile として送る', () => {
    const my = read('js/my.js');
    expect(my).toMatch(/let editBaseProfile = null;/);
    expect(my).toMatch(/editBaseProfile = \{\s*entryName: myEntryData\.entryName/);
    expect(my).toContain('baseProfile: editBaseProfile');
  });
});

describe('変更履歴のまとめ（js/entry_profile_history.js）', () => {
  const rows = [
    { id: 1, entry_id: 'e1', field: 'affiliation', old_value: '開成高等学校', new_value: '開成高', actor_kind: 'staff', created_at: '2026-12-03T05:00:00Z' },
    { id: 2, entry_id: 'e1', field: 'message', old_value: null, new_value: 'がんばる', actor_kind: 'participant', created_at: '2026-12-03T06:00:00Z' },
    { id: 3, entry_id: 'e2', field: 'affiliation', old_value: '灘高', new_value: '灘高校', actor_kind: 'staff', created_at: '2026-12-03T06:00:00Z' },
    { id: 4, entry_id: 'e2', field: 'affiliation', old_value: '灘高校', new_value: '灘高', actor_kind: 'staff', created_at: '2026-12-03T07:00:00Z' },
  ];

  it('元の入力は、その項目のいちばん古い記録の変更前の値', () => {
    const map = H.summarize([...rows].reverse());
    expect(map.get('e1').affiliation.original).toBe('開成高等学校');
    expect(map.get('e1').affiliation.lastActor).toBe('staff');
    expect(map.get('e2').affiliation.original).toBe('灘高');
    expect(map.get('e2').affiliation.changes.map(r => r.id)).toEqual([3, 4]);
  });

  it('一覧の「元：…」は、運営が直して、今の値が参加者の入力と違うときだけ', () => {
    const map = H.summarize(rows);
    expect(H.originalNote(map.get('e1'), 'affiliation', '開成高')).toBe('元：開成高等学校');
    expect(H.originalNote(map.get('e2'), 'affiliation', '灘高')).toBe('');   // 元に戻した
    expect(H.originalNote(map.get('e1'), 'message', 'がんばる')).toBe('');   // 参加者が自分で変えた
    expect(H.originalNote(undefined, 'affiliation', 'x')).toBe('');
    expect(H.hasStaffEdit(map.get('e1'))).toBe(true);
  });

  it('参加者が自分で変えたあとに運営が直したら、「元」は参加者が最後に入力した値', () => {
    const map = H.summarize([
      { id: 1, entry_id: 'e3', field: 'entry_name', old_value: '本名', new_value: 'あだな', actor_kind: 'participant' },
      { id: 2, entry_id: 'e3', field: 'entry_name', old_value: 'あだな', new_value: 'アダナ', actor_kind: 'staff' },
    ]);
    expect(H.originalNote(map.get('e3'), 'entry_name', 'アダナ')).toBe('元：あだな');
  });

  it('運営が直したあとに参加者が書き直したら、参加者の値を優先して「元」を出さない', () => {
    const map = H.summarize([
      { id: 1, entry_id: 'e4', field: 'entry_name', old_value: 'たろう', new_value: 'タロウ', actor_kind: 'staff' },
      { id: 2, entry_id: 'e4', field: 'entry_name', old_value: 'タロウ', new_value: 'たろー', actor_kind: 'participant' },
    ]);
    expect(H.originalNote(map.get('e4'), 'entry_name', 'たろー')).toBe('');
  });

  it('入力の確認: 必須・文字数・学年の選択肢（今の値から変えないときは、昔の値でも通す）', () => {
    const ok = { entryName: 'やま', affiliation: '開成高', grade: '２年', message: '' };
    expect(H.validate(ok, '２年')).toBe('');
    expect(H.validate({ ...ok, affiliation: ' ' }, '２年')).toBe('所属教育機関を入力してください。');
    expect(H.validate({ ...ok, entryName: 'あ'.repeat(21) }, '２年')).toBe('エントリーネームは20文字以内で入力してください。');
    expect(H.validate({ ...ok, message: 'あ'.repeat(101) }, '２年')).toBe('意気込みは100文字以内で入力してください。');
    expect(H.validate({ ...ok, grade: '高2' }, '２年')).toBe('学年は選択肢から選んでください。');
    expect(H.validate({ ...ok, grade: '高2' }, '高2')).toBe('');
  });

  it('変わった項目だけを拾う', () => {
    const current = { entry_name: 'やま', affiliation: '開成高等学校', grade: '２年', message: null };
    expect(H.changedFields({ entryName: 'やま', affiliation: '開成高', grade: '２年', message: '' }, current)).toEqual(['affiliation']);
  });

  it('履歴の 1 行は、誰が・どの項目を・何から何へ', () => {
    const c = H.describeChange(rows[0]);
    expect(c).toMatchObject({ actor: '運営', label: '所属教育機関', from: '開成高等学校', to: '開成高' });
    expect(c.time).toMatch(/^2026\/12\/03 \d\d:00$/);
    expect(H.describeChange(rows[1]).from).toBe('（空欄）');
  });
});

describe('運営の画面', () => {
  const settings = read('js/admin_settings.js');
  const html = read('admin.html');

  it('直すのは専用の関数（admin_update_entry_profile）。entries を直接 update しない', () => {
    const api = read('js/supabase_api.js');
    expect(api).toContain(".rpc('admin_update_entry_profile'");
    expect(api).not.toMatch(/from\('entries'\)\s*\.update/);
    expect(settings).toContain('CIQSupabaseAPI.adminUpdateEntryProfile(entry.id, values)');
  });

  it('一覧の所属などは、運営が直した列の値を出す（暗号化した入力の値を優先しない）', () => {
    expect(settings).not.toContain("pii?.affiliation || entry.affiliation");
    expect(settings).toContain('const value = entry[column] ?? pii?.[piiKey] ?? \'\';');
    expect(settings).toContain('csvCell(v.affiliation ?? pii.affiliation)');
    expect(read('js/admin_stats.js')).toContain("affiliation = v.affiliation || pii.affiliation || '';");
  });

  it('編集ダイアログがあり、元の入力と履歴を出す。文字は textContent で入れる', () => {
    expect(html).toContain('id="entry-edit-modal"');
    expect(html).toContain('id="entry-edit-history-list"');
    // 操作のための列は作らず、行を押すと開く(キーボードでも開ける)
    const entriesTable = html.slice(html.indexOf('<h2>参加者一覧</h2>'), html.indexOf('id="admin-entries-tbody"'));
    expect(entriesTable).toContain('<th>状態</th>');
    expect(entriesTable).not.toContain('<th>操作</th>');
    expect(settings).toContain("row.classList.add('entry-row-editable');");
    expect(settings).toContain('row.tabIndex = 0;');
    expect(settings).toMatch(/event\.key !== 'Enter' && event\.key !== ' '/);
    expect(html).toMatch(/<script defer src="js\/entry_profile_history\.js\?v=\d+"><\/script>\s*<script defer src="js\/admin_settings\.js/);
    const block = settings.slice(settings.indexOf('// エントリー内容の編集(公開項目の4つ)'), settings.indexOf('// 繰り上げ通知は、サーバーが宛先を復号して自動で送る。'));
    expect(block.length).toBeGreaterThan(1000);
    expect(block).not.toMatch(/innerHTML|insertAdjacentHTML/);
    expect(block).toContain('label.textContent = `元の入力：');
  });
});

describe('migration 202612030001_entry_profile_history', () => {
  const sql = read('supabase/migrations/202612030001_entry_profile_history.sql');

  it('変更履歴は、管理者だけが読める。画面にも service_role にも書く権限を渡さない', () => {
    expect(sql).toMatch(/alter table public\.entry_profile_history enable row level security;/);
    expect(sql).toMatch(/using \(public\.has_project_role\(project_id, array\['owner', 'admin'\]\)\);/);
    expect(sql).toMatch(/revoke all on public\.entry_profile_history from public, anon, authenticated, service_role;/);
    expect(sql).toMatch(/grant select on public\.entry_profile_history to authenticated, service_role;/);
    expect(sql).not.toMatch(/grant (insert|update|delete)[^;]*entry_profile_history/);
  });

  it('記録は書き換えられない。消えるのはエントリー・大会を消したとき（cascade）だけ', () => {
    expect(sql).toMatch(/entry_id uuid not null references public\.entries\(id\) on delete cascade/);
    expect(sql).toMatch(/project_id text not null references public\.projects\(id\) on delete cascade/);
    expect(sql).toMatch(/before update or delete on public\.entry_profile_history/);
    expect(sql).toMatch(/if exists \(select 1 from public\.entries e where e\.id = old\.entry_id\)\s*and exists \(select 1 from public\.projects p where p\.id = old\.project_id\) then\s*raise exception 'entry_profile_history is append-only'/);
  });

  it('記録はトリガーで取る（どの経路の変更も飛ばせない）。個人情報の列は記録しない', () => {
    expect(sql).toMatch(/after update of entry_name, affiliation, grade, message on public\.entries/);
    expect(sql).not.toMatch(/encrypted_pii|email_hash|password_hash/i);
  });

  it('運営の入口は管理者だけ。匿名には渡さない', () => {
    expect(sql).toMatch(/if not found or not public\.has_project_role\(v_entry\.project_id, array\['owner', 'admin'\]\) then/);
    expect(sql).toMatch(/revoke all on function public\.admin_update_entry_profile\(uuid, text, text, text, text\) from public, anon;/);
    expect(sql).toMatch(/grant execute on function public\.admin_update_entry_profile\(uuid, text, text, text, text\) to authenticated;/);
  });

  it('画面（authenticated）から entries を直接書き換える権限を外す', () => {
    expect(sql).toMatch(/revoke update on public\.entries from authenticated;/);
    expect(sql).toMatch(/drop policy if exists entries_update_admin on public\.entries;/);
  });
});
