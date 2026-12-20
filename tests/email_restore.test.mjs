// メールアドレスの復元: Brevo の送信記録から、mid(メッセージID)でエントリーと結びつける
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(__dirname, '..', p), 'utf8');
function load() {
  const module = { exports: {} };
  return new Function('module', 'exports', 'globalThis', read('js/email_restore.js') + '; return module.exports;')(module, module.exports, {});
}
const R = load();

describe('送信記録のファイルを読む', () => {
  it('タブ・カンマ・セミコロンのどれで区切っていても読める。見出しは小文字にそろえる', () => {
    for (const d of ['\t', ',', ';']) {
      const rows = R.parseDelimited(['st_text', 'ts', 'sub', 'email', 'mid'].join(d) + '\n' + ['Delivered', '2026-11-14', '件名', 'A@Example.com', '<1@x>'].join(d) + '\n');
      expect(rows).toEqual([{ st_text: 'Delivered', ts: '2026-11-14', sub: '件名', email: 'A@Example.com', mid: '<1@x>' }]);
    }
  });
  it('引用符で囲んだ値の中の区切り文字・改行・"" と、先頭の BOM を扱える', () => {
    const rows = R.parseDelimited('\uFEFFsub,email,mid\r\n"【CIQ】エントリー完了（No.1）, 再送","a@x.jp","<m""1@x>"\r\n"二行\n目",b@x.jp,<m2@x>\r\n');
    expect(rows[0]).toEqual({ sub: '【CIQ】エントリー完了（No.1）, 再送', email: 'a@x.jp', mid: '<m"1@x>' });
    expect(rows[1].sub).toBe('二行\n目');
    expect(rows).toHaveLength(2);
  });
});

describe('エントリーとの結びつけ', () => {
  const events = [
    { provider_message_id: '<a@smtp>', entry_id: 'e1', created_at: '2026-11-14T11:00:00Z' },
    { provider_message_id: '<b@smtp>', entry_id: 'e1', created_at: '2026-11-20T11:00:00Z' },
    { provider_message_id: '<c@smtp>', entry_id: 'e2', created_at: '2026-11-15T11:00:00Z' },
    { provider_message_id: '<v@smtp>', entry_id: null, created_at: '2026-11-15T11:00:00Z' },
  ];
  it('mid で結びつけ、同じエントリーはいちばん新しい送信のアドレスにする。<> の有無・大文字小文字の違いは吸収する', () => {
    const c = R.buildRestoreCandidates([
      { email: 'Old@X.jp', mid: '<a@smtp>' },
      { email: 'new@x.jp', mid: 'B@SMTP' },
      { email: 'two@x.jp', mid: '<c@smtp>' },
      { email: 'code@x.jp', mid: '<v@smtp>' },   // エントリーに結びつかない送信(認証コード)は使わない
      { email: 'nobody@x.jp', mid: '<zzz@smtp>' },
    ], events);
    expect([...c.entries()].map(([id, v]) => [id, v.email])).toEqual([['e1', 'new@x.jp'], ['e2', 'two@x.jp']]);
  });
  it('戻す中身は、メールと今の公開項目。氏名・カナは空', () => {
    const pii = R.buildRestoredPii({ entry_name: 'N', affiliation: 'A高', grade: '2年', is_chubu: true, message: 'M', inquiry: null }, 'a@x.jp');
    expect(pii).toEqual({ email: 'a@x.jp', familyName: '', firstName: '', familyNameKana: '', firstNameKana: '', affiliation: 'A高', grade: '2年', entryName: 'N', isChubu: true, message: 'M', inquiry: '' });
  });
});

describe('管理画面とサーバー', () => {
  const admin = read('js/admin.js');
  const fn = read('supabase/functions/restore-entry-emails/index.ts');
  it('ブラウザは、大会の今の公開鍵で暗号化してから送る。メールアドレスは保存しない', () => {
    expect(admin).toMatch(/AppCrypto\.encryptRSA\(JSON\.stringify\(pii\), adminProjectPublicKey\)/);
    expect(admin).toMatch(/restoreEntryEmails\(projectId, adminProjectPublicKey\.n,/);
  });
  it('サーバーは、運営だけ・公開鍵が今のものか・ログインの照合用の値と一致するかを確かめてから保存する', () => {
    expect(fn).toMatch(/requireAdminMember\(supabase, projectId, token\)/);
    expect(fn).toMatch(/String\(body\.publicKeyN \|\| ''\) !== String\(publicKey\.n\)/);
    expect(fn).toMatch(/pepperHash\(await emailHashFromNormalized\(email\)\)/);
    expect(fn).toMatch(/rpc\('restore_entry_email'/);
    expect(fn).not.toMatch(/console\.(log|info)\(.*email/);
  });
  it('restore_entry_email は古い鍵の行・キャンセル済みでない行だけに書き、氏名の入れ直しが要る印を立てる', () => {
    const sql = read('supabase/migrations/202612200002_entry_email_restore.sql');
    expect(sql).toMatch(/and e\.status <> 'canceled'\s+and coalesce\(e\.pii_key_version, 0\) < p\.pii_key_version;/);
    expect(sql).toMatch(/perform set_config\('ciq\.pii_names_missing', 'true', true\);/);
    expect(sql).toMatch(/grant execute on function public\.restore_entry_email\(text, uuid, text\) to service_role;/);
    expect(sql).not.toMatch(/grant execute on function public\.restore_entry_email\(text, uuid, text\) to authenticated/);
  });
});

describe('restore-entry-emails（関数）', async () => {
  const { createFakeDb, loadFunction } = await import('./helpers/edge_harness.mjs');
  const { createHash } = await import('node:crypto');
  const sha = (v) => createHash('sha256').update(v).digest('hex');
  const PROJECT = 'ciq9';
  const users = { 'tok-admin': { id: 'u-admin' }, 'tok-scorer': { id: 'u-scorer' } };
  const members = [
    { id: 'm-admin', project_id: PROJECT, user_id: 'u-admin', role: 'admin', status: 'active' },
    { id: 'm-scorer', project_id: PROJECT, user_id: 'u-scorer', role: 'scorer', status: 'active' },
  ];
  const E1 = '11111111-1111-4111-8111-111111111111';
  const E2 = '22222222-2222-4222-8222-222222222222';
  const PUB = { kty: 'RSA', n: 'n'.repeat(342), e: 'AQAB' };

  async function make() {
    const restored = [];
    const db = createFakeDb({ projects: [{ id: PROJECT, rsa_public_key: PUB }], project_members: members, entries: [] }, {
      users,
      rpc: {
        restore_entry_email: (a) => { restored.push(a); return { data: true, error: null }; },
        log_service_event: () => ({ data: null, error: null }),
      },
    });
    const call = await loadFunction('restore-entry-emails', { db });
    const { pepperHash } = await import('../supabase/functions/_shared/participant_hash.ts');
    db.tables.entries.push(
      { id: E1, project_id: PROJECT, email_hash_v2: await pepperHash(sha('a@example.com')) },
      { id: E2, project_id: PROJECT, email_hash_v2: await pepperHash(sha('b@example.com')) },
    );
    return { call, restored };
  }

  it('ログインの照合用の値と一致した行だけ保存する。応答にメールアドレスを出さない', async () => {
    const { call, restored } = await make();
    const r = await call({ projectId: PROJECT, publicKeyN: PUB.n, items: [
      { entryId: E1, email: ' A@Example.com ', encryptedPii: 'QUJD' },
      { entryId: E2, email: 'wrong@example.com', encryptedPii: 'QUJD' },
    ] }, { token: 'tok-admin' });
    expect(r.status).toBe(200);
    expect(r.json.counts).toEqual({ restored: 1, mismatch: 1, skipped: 0, invalid: 0 });
    expect(restored.map(a => a.p_entry_id)).toEqual([E1]);
    expect(JSON.stringify(r.json)).not.toContain('example.com');
  });

  it('採点者は使えない。古い公開鍵で暗号化した（作り直しの前に開いた画面）ものは 409', async () => {
    const { call, restored } = await make();
    expect((await call({ projectId: PROJECT, publicKeyN: PUB.n, items: [{ entryId: E1, email: 'a@example.com', encryptedPii: 'QUJD' }] }, { token: 'tok-scorer' })).status).toBe(403);
    const stale = await call({ projectId: PROJECT, publicKeyN: 'old', items: [{ entryId: E1, email: 'a@example.com', encryptedPii: 'QUJD' }] }, { token: 'tok-admin' });
    expect(stale.status).toBe(409);
    expect(stale.json.code).toBe('STALE_PUBLIC_KEY');
    expect(restored).toHaveLength(0);
  });

  it('形式の誤り（ID・アドレス・暗号の形）は保存しない', async () => {
    const { call, restored } = await make();
    const r = await call({ projectId: PROJECT, publicKeyN: PUB.n, items: [
      { entryId: 'x', email: 'a@example.com', encryptedPii: 'QUJD' },
      { entryId: E1, email: 'not-an-email', encryptedPii: 'QUJD' },
      { entryId: E1, email: 'a@example.com', encryptedPii: '<script>' },
    ] }, { token: 'tok-admin' });
    expect(r.json.counts.invalid).toBe(3);
    expect(restored).toHaveLength(0);
  });
});

describe('繰り上げ通知の送り直し', () => {
  const sql = read('supabase/migrations/202612210001_retry_promotion_notices.sql');
  const settings = read('js/admin_settings.js');
  it('運営だけが、送れなかった通知を「送信待ち」に戻せる。キャンセルした人は対象外', () => {
    expect(sql).toMatch(/has_project_role\(p_project_id, array\['owner', 'admin'\]\)/);
    expect(sql).toMatch(/and waitlist_promotion_notice = 'failed'\s+and status in \('registered', 'late'\);/);
    expect(sql).toMatch(/revoke all on function public\.retry_promotion_notices\(text\) from public, anon;/);
  });
  it('管理画面は、戻してから送信を依頼する(宛先は扱わない)', () => {
    const fn = settings.slice(settings.indexOf('async function retryPromotionNotices'));
    expect(fn).toMatch(/await showConfirm\(/);
    expect(fn).toMatch(/retryPromotionNotices\(projectId\)[\s\S]*processPromotionNotices\(projectId\)/);
    expect(settings).toMatch(/updatePromotionRetrySection\(entries\);/);
  });
});
