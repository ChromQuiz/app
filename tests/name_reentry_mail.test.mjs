// 氏名の入れ直しのお願いのメール(send-email の name_reentry_requests)。
// 本物の鍵で暗号化した宛先を、サーバーが復号して送ること、送る相手・二重送信の防止・権限を確かめる。

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createFakeDb, loadFunction } from './helpers/edge_harness.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const PROJECT = 'ciq13';
const KEY_SECRET = 'project-key-secret-0123456789abcdef0123456789abcdef';
const SITE = 'https://chromquiz.github.io/app/';
const CRON = 'cron-secret-0123456789abcdef';
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function appCrypto() {
  if (!globalThis.AppCrypto) {
    const source = read('js/crypto.js').replace(/^const AppCrypto =/m, 'globalThis.AppCrypto =').replace(/window\.AppCrypto = AppCrypto;/, '');
    new Function(source)();
  }
  return globalThis.AppCrypto;
}

async function setup({ wrongKey = false, mailAt = null } = {}) {
  const sent = [];
  const mocks = { '_shared/email_provider.ts': () => ({ emailProviderName: () => 'brevo', sendProviderEmail: async (m) => { sent.push(m); return { provider: 'brevo', providerMessageId: `mid-${sent.length}` }; } }) };
  const users = { 'tok-admin': { id: 'u-admin' }, 'tok-scorer': { id: 'u-scorer' } };
  const members = [
    { id: 'm1', project_id: PROJECT, user_id: 'u-admin', role: 'admin', status: 'active' },
    { id: 'm2', project_id: PROJECT, user_id: 'u-scorer', role: 'scorer', status: 'active' },
  ];
  const AppCrypto = await appCrypto();
  const pair = await AppCrypto.generateRSAKeyPair();
  const other = await AppCrypto.generateRSAKeyPair();
  const db = createFakeDb({
    projects: [{ id: PROJECT, name: 'CIQ the 13th', rsa_public_key: pair.publicKeyJwk, pii_key_version: 2, waitlist_promotion_period_end: '2026-12-24T15:00:00Z', name_reentry_mail_at: mailAt }],
    project_members: members,
    project_private_keys: [],
    entries: [],
    email_events: [],
    audit_logs: [],
    cron_heartbeats: [],
  }, { users, rpc: { log_service_event: () => ({ data: null, error: null }), rate_limit_hit: () => ({ data: 0, error: null }) } });
  const call = await loadFunction('send-email', { db, env: { PROJECT_KEY_ENCRYPTION_SECRET: KEY_SECRET, CIQ_SITE_URL: SITE, CIQ_CRON_SECRET: CRON }, mocks });
  const { wrapPrivateKey } = await import('../supabase/functions/_shared/project_key.ts');
  db.tables.project_private_keys.push({ project_id: PROJECT, encrypted_private_key: await wrapPrivateKey(wrongKey ? other.privateKeyJwk : pair.privateKeyJwk) });
  const enc = async (email) => AppCrypto.encryptRSA(JSON.stringify({ email, familyName: '', firstName: '' }), pair.publicKeyJwk);
  db.tables.entries.push(
    { id: id(1), project_id: PROJECT, entry_number: 1, status: 'registered', pii_key_version: 2, pii_names_missing: true, encrypted_pii: await enc('a@example.com') },
    { id: id(2), project_id: PROJECT, entry_number: 2, status: 'late', pii_key_version: 2, pii_names_missing: true, encrypted_pii: await enc('b@example.com') },
    { id: id(3), project_id: PROJECT, entry_number: 3, status: 'canceled', pii_key_version: 1, pii_names_missing: false, encrypted_pii: 'old' },
    { id: id(4), project_id: PROJECT, entry_number: 4, status: 'registered', pii_key_version: 2, pii_names_missing: false, encrypted_pii: await enc('d@example.com') },
  );
  const ask = (data = {}, token = 'tok-admin') => call({ type: 'name_reentry_requests', projectId: PROJECT, data }, { token });
  const cron = () => call({ type: 'process_promotions' }, { headers: { 'x-ciq-cron-secret': CRON } });
  return { db, sent, ask, cron, call };
}

describe('send-email: name_reentry_requests', () => {
  it('呼べるのは、その大会の所有者・管理者だけ', async () => {
    const { ask, sent } = await setup();
    expect((await ask({ dryRun: true }, null)).status).toBe(403);
    expect((await ask({ dryRun: true }, 'tok-scorer')).status).toBe(403);
    expect(sent).toHaveLength(0);
  });

  it('dryRun は人数だけを返し、送らない。対象は、まだ入れ直していない、キャンセルしていない人', async () => {
    const { ask, sent } = await setup();
    const r = await ask({ dryRun: true });
    expect(r.json).toMatchObject({ ok: true, pending: 2, sent: 0 });
    expect(sent).toHaveLength(0);
  });

  it('宛先をサーバーで復号して送る。文面・期限・マイエントリーのリンクが入り、宛先は応答に出ない', async () => {
    const { ask, sent, db } = await setup();
    const r = await ask({});
    expect(r.json).toMatchObject({ ok: true, pending: 2, sent: 2, failed: 0, remaining: 0, lastEntryNumber: 2 });
    expect(sent.map((m) => m.to)).toEqual(['a@example.com', 'b@example.com']);
    expect(sent[0].subject).toBe('【CIQ the 13th】氏名とフリガナの再入力のお願い（No.001）');
    expect(sent[0].text).toContain('システムの不具合により、エントリーの際にご入力いただいた氏名とフリガナのデータが失われました。ご迷惑をおかけし、誠に申し訳ありません。');
    expect(sent[0].text).toContain('お手数ですが、2026年12月24日 23:59までに、マイエントリーから氏名とフリガナを改めてご入力ください。ログインすると入力欄が表示されます。');
    expect(sent[0].text).toContain('マイエントリー：https://chromquiz.github.io/app/my.html?pid=ciq13');
    expect(sent[0].text).toContain('・エントリーは引き続き有効です。受付番号、受付用二次元コード、エントリーネーム、所属、学年は変わりません。');
    expect(sent[0].text).toContain('・個人情報が外部に漏れたものではありません。');
    expect(sent[0].text).toContain('CIQ the 13th 実行委員会');
    expect(sent[0].text).not.toContain('受付番号：');
    expect(sent[0].html).toContain('>マイエントリー<');
    expect(JSON.stringify(r.json)).not.toContain('@example.com');
    expect(db.tables.email_events.filter((e) => e.template === 'name_reentry_request' && e.status === 'sent')).toHaveLength(2);
  });

  it('一度送った人には、二度送らない', async () => {
    const { ask, sent } = await setup();
    await ask({});
    const again = await ask({});
    expect(again.json).toMatchObject({ pending: 0, sent: 0 });
    expect(sent).toHaveLength(2);
  });

  it('受付番号の続きから頼める(送れなかった人で止まらない)', async () => {
    const { ask, sent } = await setup();
    const r = await ask({ afterEntryNumber: 1 });
    expect(r.json).toMatchObject({ pending: 1, sent: 1 });
    expect(sent.map((m) => m.to)).toEqual(['b@example.com']);
  });

  it('保存してある秘密鍵が大会の公開鍵と対でなければ、送らない(409)', async () => {
    const { ask, sent } = await setup({ wrongKey: true });
    const r = await ask({});
    expect(r.status).toBe(409);
    expect(sent).toHaveLength(0);
  });

  it('宛先や個人情報をログに出さない', () => {
    const src = read('supabase/functions/_shared/name_reentry_mail.ts');
    for (const m of src.matchAll(/console\.(log|error|warn)\(([^;]*)\)/g)) {
      expect(m[2]).not.toMatch(/email|pii\b|familyName/);
    }
  });
});

describe('決めた時刻の自動送信(定期実行の process_promotions)', () => {
  it('予定の時刻を過ぎていれば、定期実行が送り、送り終えたら予定を消す。二度目は送らない', async () => {
    const { db, sent, cron } = await setup({ mailAt: '2000-01-01T00:00:00Z' });
    const r = await cron();
    expect(r.json.nameReentry).toEqual({ [PROJECT]: { sent: 2, failed: 0, done: true } });
    expect(sent.map((m) => m.to)).toEqual(['a@example.com', 'b@example.com']);
    expect(db.tables.projects[0].name_reentry_mail_at).toBe(null);
    expect(db.tables.cron_heartbeats[0].name).toBe('send-email');
    await cron();
    expect(sent).toHaveLength(2);
  });

  it('予定がない・まだ時刻になっていないときは送らない', async () => {
    for (const mailAt of [null, '2099-01-01T00:00:00Z']) {
      const { sent, cron, db } = await setup({ mailAt });
      await cron();
      expect(sent, String(mailAt)).toHaveLength(0);
      expect(db.tables.projects[0].name_reentry_mail_at).toBe(mailAt);
    }
  });

  it('合言葉のない呼び出し(管理者など)では、自動送信は動かない', async () => {
    const { sent, call, db } = await setup({ mailAt: '2000-01-01T00:00:00Z' });
    const r = await call({ type: 'process_promotions', projectId: PROJECT }, { token: 'tok-admin' });
    expect(r.status).toBe(200);
    expect(sent).toHaveLength(0);
    expect(db.tables.projects[0].name_reentry_mail_at).toBe('2000-01-01T00:00:00Z');
  });
});
