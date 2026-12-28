// 成績照会のお知らせのメール(send-email の disclosure_notices)。
// 本物の鍵で暗号化した宛先を、サーバーが復号して送ること、送る相手・送れる条件・二重送信の防止・権限を確かめる。

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createFakeDb, loadFunction } from './helpers/edge_harness.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const PROJECT = 'ciq13';
const KEY_SECRET = 'project-key-secret-0123456789abcdef0123456789abcdef';
const CRON = 'cron-secret-0123456789abcdef';
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function appCrypto() {
  if (!globalThis.AppCrypto) {
    const source = read('js/crypto.js').replace(/^const AppCrypto =/m, 'globalThis.AppCrypto =').replace(/window\.AppCrypto = AppCrypto;/, '');
    new Function(source)();
  }
  return globalThis.AppCrypto;
}

// RSA の鍵を作るのは重いので、このファイルの中では使い回す
let keyPairs = null;
async function testKeyPairs() {
  const AppCrypto = await appCrypto();
  keyPairs ??= Promise.all([AppCrypto.generateRSAKeyPair(), AppCrypto.generateRSAKeyPair()]);
  return keyPairs;
}

async function setup({ wrongKey = false, confirmed = true, project = {}, extra = 0, failFor = [] } = {}) {
  const sent = [];
  const failing = new Set(failFor);
  const mocks = { '_shared/email_provider.ts': () => ({ emailProviderName: () => 'brevo', sendProviderEmail: async (m) => {
    if (failing.has(m.to)) throw new Error('Brevo send failed: 500');
    sent.push(m);
    return { provider: 'brevo', providerMessageId: `mid-${sent.length}` };
  } }) };
  const AppCrypto = await appCrypto();
  const [pair, other] = await testKeyPairs();
  const db = createFakeDb({
    projects: [{ id: PROJECT, name: 'CIQ the 13th', rsa_public_key: pair.publicKeyJwk, pii_key_version: 1, disclosure_enabled: true, disclosure_period_start: '2000-01-01T00:00:00Z', disclosure_period_end: '2098-12-31T15:00:00Z', ...project }],
    project_members: [
      { id: 'm1', project_id: PROJECT, user_id: 'u-admin', role: 'admin', status: 'active' },
      { id: 'm2', project_id: PROJECT, user_id: 'u-scorer', role: 'scorer', status: 'active' },
      { id: 'm3', project_id: 'other', user_id: 'u-other', role: 'owner', status: 'active' },
    ],
    project_private_keys: [], entries: [], email_events: [], cron_heartbeats: [],
  }, {
    users: { 'tok-admin': { id: 'u-admin' }, 'tok-scorer': { id: 'u-scorer' }, 'tok-other': { id: 'u-other' } },
    rpc: {
      log_service_event: () => ({ data: null, error: null }),
      scoring_confirmation: () => ({ data: [{ confirmed }], error: null }),
    },
  });
  const call = await loadFunction('send-email', { db, env: { PROJECT_KEY_ENCRYPTION_SECRET: KEY_SECRET, CIQ_SITE_URL: 'https://chromquiz.github.io/app/', CIQ_CRON_SECRET: CRON }, mocks });
  const { wrapPrivateKey } = await import('../supabase/functions/_shared/project_key.ts');
  db.tables.project_private_keys.push({ project_id: PROJECT, encrypted_private_key: await wrapPrivateKey(wrongKey ? other.privateKeyJwk : pair.privateKeyJwk) });
  const entry = async (n, email, over = {}) => ({ id: id(n), project_id: PROJECT, entry_number: n, status: 'registered', checked_in: true, pii_key_version: 1, encrypted_pii: await AppCrypto.encryptRSA(JSON.stringify({ email }), pair.publicKeyJwk), ...over });
  db.tables.entries.push(
    await entry(1, 'a@example.com'),
    await entry(2, 'b@example.com', { status: 'late' }),
    await entry(3, 'c@example.com', { checked_in: false }),
    await entry(4, 'd@example.com', { status: 'canceled' }),
    await entry(5, 'e@example.com', { project_id: 'other' }),
  );
  for (let n = 0; n < extra; n += 1) db.tables.entries.push(await entry(10 + n, `x${n}@example.com`));
  const ask = (data = {}, token = 'tok-admin') => call({ type: 'disclosure_notices', projectId: PROJECT, data }, { token });
  return { db, sent, ask, call, failing };
}

describe('send-email: disclosure_notices', () => {
  it('呼べるのは、その大会の所有者・管理者だけ', async () => {
    const { ask, sent } = await setup();
    for (const token of [null, 'tok-scorer', 'tok-other']) expect((await ask({}, token)).status).toBe(403);
    expect(sent).toHaveLength(0);
  });

  it('dryRun は人数だけを返し、送らない。対象は受付済みの人だけ', async () => {
    const { ask, sent } = await setup();
    expect((await ask({ dryRun: true })).json).toMatchObject({ ok: true, ready: true, pending: 2, sent: 0 });
    expect(sent).toHaveLength(0);
  });

  it('件名・受付番号・期限・リンクが入り、点数や宛先は出さない', async () => {
    const { ask, sent, db } = await setup();
    const r = await ask();
    expect(r.json).toMatchObject({ ok: true, sent: 2, failed: 0, remaining: 0, lastEntryNumber: 2 });
    expect(sent.map((m) => m.to)).toEqual(['a@example.com', 'b@example.com']);
    expect(sent[0].subject).toBe('【CIQ the 13th】成績照会のお知らせ（No.001）');
    expect(sent[0].text).toBe([
      'CIQ the 13thにご参加いただき、ありがとうございました。',
      '成績照会を開始しました。点数と順位を、マイエントリーからご覧いただけます。',
      '受付番号：001',
      '照会期間：2098年12月31日 23:59まで',
      'マイエントリー：https://chromquiz.github.io/app/my.html?pid=ciq13',
    ].join('\n'));
    expect(sent[0].html).toContain('href="https://chromquiz.github.io/app/my.html?pid=ciq13"');
    expect(sent[0].html).toContain('照会期間');
    expect(JSON.stringify(r.json)).not.toContain('@example.com');
    expect(db.tables.email_events.filter((e) => e.template === 'disclosure_notice' && e.status === 'sent')).toHaveLength(2);
  });

  it('照会期間の終了が未設定なら、期限の行を出さない', async () => {
    const { ask, sent } = await setup({ project: { disclosure_period_end: null } });
    await ask();
    expect(sent[0].text).not.toContain('照会期間');
    expect(sent[0].html).not.toContain('照会期間');
  });

  it('参加者が成績を見られないあいだは、送らない(409)', async () => {
    for (const opts of [
      { confirmed: false },
      { project: { disclosure_enabled: false } },
      { project: { disclosure_period_start: '2099-01-01T00:00:00Z', disclosure_period_end: null } },
      { project: { disclosure_period_end: '2001-01-01T00:00:00Z' } },
    ]) {
      const { ask, sent } = await setup(opts);
      expect((await ask({ dryRun: true })).json, JSON.stringify(opts)).toMatchObject({ ready: false });
      expect((await ask()).status, JSON.stringify(opts)).toBe(409);
      expect(sent).toHaveLength(0);
    }
  });

  it('一度送った人には、二度送らない。送れなかった人にだけ、もう一度送れる', async () => {
    const { ask, sent, failing } = await setup({ failFor: ['b@example.com'] });
    expect((await ask()).json).toMatchObject({ sent: 1, failed: 1 });
    failing.clear();
    expect((await ask()).json).toMatchObject({ pending: 1, sent: 1, failed: 0 });
    expect((await ask()).json).toMatchObject({ pending: 0, sent: 0 });
    expect(sent.map((m) => m.to)).toEqual(['a@example.com', 'b@example.com']);
  });

  it('2人の管理者が同時に押しても、同じ人に2通送らない', async () => {
    const { ask, sent, db } = await setup();
    // 一覧を作ったあとに、別の管理者が受付番号2の人へ送り始めた状態を作る
    const realPush = sent.push.bind(sent);
    sent.push = (m) => { db.tables.email_events.push({ id: 'race', project_id: PROJECT, entry_id: id(2), template: 'disclosure_notice', status: 'queued' }); return realPush(m); };
    expect((await ask()).json).toMatchObject({ sent: 1, failed: 0, remaining: 0 });
    expect(sent.map((m) => m.to)).toEqual(['a@example.com']);
  });

  it('30件ずつ送り、続きの受付番号から全員に届く', async () => {
    const { ask, sent } = await setup({ extra: 33 });
    const first = await ask();
    expect(first.json).toMatchObject({ pending: 35, sent: 30, remaining: 5 });
    const second = await ask({ afterEntryNumber: first.json.lastEntryNumber });
    expect(second.json).toMatchObject({ sent: 5, remaining: 0 });
    expect(new Set(sent.map((m) => m.to)).size).toBe(35);
  });

  it('保存してある秘密鍵が大会の公開鍵と対でなければ、送らない(409)', async () => {
    const { ask, sent } = await setup({ wrongKey: true });
    expect((await ask()).status).toBe(409);
    expect(sent).toHaveLength(0);
  });

  it('定期実行では送らない', async () => {
    const { call, sent } = await setup();
    await call({ type: 'process_promotions' }, { headers: { 'x-ciq-cron-secret': CRON } });
    expect(sent).toHaveLength(0);
  });

  it('宛先や個人情報をログに出さない', () => {
    const src = read('supabase/functions/_shared/disclosure_notice_mail.ts');
    for (const m of src.matchAll(/console\.(log|error|warn)\(([^;]*)\)/g)) expect(m[2]).not.toMatch(/email|pii\b/);
  });
});
