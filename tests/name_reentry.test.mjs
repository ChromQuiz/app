// 氏名・カナの入れ直し(大会の鍵を作り直した大会)。
// サーバーの判定(_shared/name_reentry.ts)・Edge Function reenter-entry-names・管理画面のバッジの判定・migration を確かめる。

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createFakeDb, loadFunction } from './helpers/edge_harness.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const PROJECT = 'ciq13';
const EMAIL = 'taro@example.com';
const ME = '11111111-1111-4111-8111-111111111111';
const PUB_N = 'N'.repeat(342);
const FUTURE = '2099-01-01T00:00:00Z';
const PAST = '2000-01-01T00:00:00Z';

describe('nameReentryState(my-entry と reenter-entry-names の判定)', async () => {
  const { nameReentryState } = await import('../supabase/functions/_shared/name_reentry.ts');
  const project = { pii_key_version: 2, waitlist_promotion_period_end: FUTURE };

  it('古い鍵のまま・氏名が空の人は、入れ直しが要る。期限のあとも入れられる', () => {
    expect(nameReentryState({ status: 'registered', pii_key_version: 2, pii_names_missing: true }, project))
      .toEqual({ required: true, available: true, done: false, deadline: FUTURE });
    expect(nameReentryState({ status: 'late', pii_key_version: 1, pii_names_missing: false }, { ...project, waitlist_promotion_period_end: PAST }))
      .toMatchObject({ required: true, available: true });
  });

  it('入れ直した人は、期限まで書き直せる。期限のあとは出さない', () => {
    const done = { status: 'registered', pii_key_version: 2, pii_names_missing: false, pii_reentered_at: '2026-12-21T00:00:00Z' };
    expect(nameReentryState(done, project)).toEqual({ required: false, available: true, done: true, deadline: FUTURE });
    expect(nameReentryState(done, { ...project, waitlist_promotion_period_end: PAST })).toMatchObject({ available: false, done: true });
  });

  it('キャンセル済み・関係のない人には出さない', () => {
    expect(nameReentryState({ status: 'canceled', pii_key_version: 1, pii_names_missing: true }, project).available).toBe(false);
    expect(nameReentryState({ status: 'registered', pii_key_version: 2, pii_names_missing: false }, project))
      .toEqual({ required: false, available: false, done: false, deadline: FUTURE });
  });
});

describe('reenter-entry-names', () => {
  async function setup(entry = {}, rpcResult = 'ok') {
    const calls = [];
    const db = createFakeDb({
      projects: [{ id: PROJECT, rsa_public_key: { kty: 'RSA', n: PUB_N, e: 'AQAB' }, pii_key_version: 2, waitlist_promotion_period_end: FUTURE }],
      entries: [],
      participant_auth_events: [],
      audit_logs: [],
    }, {
      rpc: {
        reenter_entry_names: (args) => {
          calls.push(args);
          if (rpcResult === 'ok') {
            const row = db.tables.entries.find((e) => e.id === args.p_entry_id);
            Object.assign(row, { encrypted_pii: args.p_encrypted_pii, pii_names_missing: false, pii_reentered_at: '2026-12-21T00:00:00Z' });
          }
          return { data: rpcResult, error: null };
        },
        log_service_event: () => ({ data: null, error: null }),
      },
    });
    const call = await loadFunction('reenter-entry-names', { db });
    const { pepperHash } = await import('../supabase/functions/_shared/participant_hash.ts');
    const { issueParticipantToken } = await import('../supabase/functions/_shared/participant_auth.ts');
    db.tables.entries.push({
      id: ME, project_id: PROJECT, entry_number: 7, status: 'registered', checked_in: false,
      pii_key_version: 2, pii_names_missing: true, pii_reentered_at: null,
      email_hash_v2: await pepperHash(sha(EMAIL)), ...entry,
    });
    const { token } = await issueParticipantToken({ projectId: PROJECT, entryId: ME, emailHash: sha(EMAIL) });
    const body = { projectId: PROJECT, token, email: EMAIL, publicKeyN: PUB_N, encryptedPii: 'QUJD'.repeat(30) };
    return { db, call, body, calls };
  }

  it('本人のトークン・今の公開鍵・ログインのメールアドレスがそろえば保存し、入れ直し済みになる', async () => {
    const { call, body, calls } = await setup();
    const r = await call(body);
    expect(r.status).toBe(200);
    expect(r.json.nameReentry).toMatchObject({ required: false, done: true, available: true });
    expect(calls).toEqual([{ p_project_id: PROJECT, p_entry_id: ME, p_encrypted_pii: body.encryptedPii }]);
    expect(JSON.stringify(r.json)).not.toContain(EMAIL);
  });

  it('メールアドレスは大文字・全角でも、ログインのものと同じなら通る', async () => {
    const { call, body } = await setup();
    expect((await call({ ...body, email: 'ＴＡＲＯ@Example.com' })).status).toBe(200);
  });

  it('作り直す前の公開鍵で暗号化していたら、保存しない(409、再読み込みの案内)', async () => {
    const { call, body, calls } = await setup();
    const r = await call({ ...body, publicKeyN: 'OLD'.repeat(120) });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('STALE_PUBLIC_KEY');
    expect(calls).toHaveLength(0);
  });

  it('ログインのメールアドレスと違うアドレスは、保存しない', async () => {
    const { call, body, calls } = await setup();
    const r = await call({ ...body, email: 'other@example.com' });
    expect(r.status).toBe(409);
    expect(calls).toHaveLength(0);
  });

  it('トークンがない・壊れている・形のおかしい暗号は断る', async () => {
    const { call, body, calls } = await setup();
    expect((await call({ ...body, token: undefined })).status).toBe(401);
    expect((await call({ ...body, token: 'x.y' })).status).toBe(401);
    expect((await call({ ...body, encryptedPii: '<script>' })).status).toBe(400);
    expect((await call({ ...body, encryptedPii: 'A'.repeat(20001) })).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('DB が断ったとき(キャンセル済み・期限切れなど)は、その理由を返す', async () => {
    for (const [result, status] of [['canceled', 409], ['closed', 409], ['not_needed', 409], ['not_found', 404]]) {
      const { call, body } = await setup({}, result);
      const r = await call(body);
      expect(r.status, result).toBe(status);
      expect(r.json.code).toBe(result);
    }
  });
});

describe('管理画面のバッジ(CIQEmailRestore.nameReentryStatus)', () => {
  const module = { exports: {} };
  const { nameReentryStatus, summarizeNameReentry } = new Function('module', 'exports', 'globalThis', read('js/email_restore.js') + '; return module.exports;')(module, module.exports, {});
  it('まだの人は「再入力待ち」、済んだ人は「再入力済み」、キャンセル済みと関係のない人は出さない', () => {
    expect(nameReentryStatus({ pii_key_version: 2, pii_names_missing: true, project_pii_key_version: 2 }, 'registered')).toBe('waiting');
    expect(nameReentryStatus({ pii_key_version: 1, pii_names_missing: false, project_pii_key_version: 2 }, 'late')).toBe('waiting');
    expect(nameReentryStatus({ pii_key_version: 2, pii_names_missing: false, project_pii_key_version: 2, pii_reentered_at: 'x' }, 'registered')).toBe('done');
    expect(nameReentryStatus({ pii_key_version: 1, pii_names_missing: false, project_pii_key_version: 2 }, 'canceled')).toBe(null);
    expect(nameReentryStatus({ pii_key_version: 2, pii_names_missing: false, project_pii_key_version: 2 }, 'registered')).toBe(null);
    expect(nameReentryStatus(undefined, 'registered')).toBe(null);
  });
  it('残りの人数を数える', () => {
    const states = [
      { entry_id: 'a', pii_key_version: 2, pii_names_missing: true, project_pii_key_version: 2 },
      { entry_id: 'b', pii_key_version: 2, pii_names_missing: false, project_pii_key_version: 2, pii_reentered_at: 'x' },
      { entry_id: 'c', pii_key_version: 1, pii_names_missing: false, project_pii_key_version: 2 },
    ];
    expect(summarizeNameReentry(states, [{ id: 'a', status: 'registered' }, { id: 'b', status: 'registered' }, { id: 'c', status: 'canceled' }]))
      .toEqual({ waiting: 1, done: 1 });
  });
});

describe('migration 202612210002_entry_name_reentry', () => {
  const sql = read('supabase/migrations/202612210002_entry_name_reentry.sql');
  it('入れ直しの保存は service_role だけが呼べる。キャンセル済みには書かない', () => {
    expect(sql).toMatch(/revoke all on function public\.reenter_entry_names\(text, uuid, text\) from public, anon, authenticated;/);
    expect(sql).toMatch(/grant execute on function public\.reenter_entry_names\(text, uuid, text\) to service_role;/);
    expect(sql).toMatch(/if v_status = 'canceled' then\s*return 'canceled';/);
    expect(sql).toMatch(/now\(\) >= v_deadline then\s*return 'closed';/);
  });
  it('入れ直した日時は、トリガーが決める(ブラウザから直接は書けない)', () => {
    expect(sql).toMatch(/new\.pii_reentered_at := old\.pii_reentered_at;/);
    expect(sql).toMatch(/new\.pii_reentered_at := now\(\);/);
  });
});

describe('画面とサーバーが、今の公開鍵の確認をする', () => {
  it('エントリー・編集・入れ直しは、公開鍵の n を送り、サーバーが今の鍵と比べる', () => {
    expect(read('js/entry.js')).toMatch(/publicKeyN: publicKeyJwk\.n/);
    const my = read('js/my.js');
    expect(my.match(/publicKeyN: publicKeyJwk\.n/g)).toHaveLength(2);
    for (const fn of ['create-entry', 'edit-entry', 'reenter-entry-names']) {
      expect(read(`supabase/functions/${fn}/index.ts`), fn).toMatch(/String\(body\.publicKeyN \|\| ''\) !== String\(publicKey\.n\)/);
    }
  });
  it('マイエントリーの入れ直しの欄は、いちばん上にあり、初めは隠してある', () => {
    const html = read('my.html');
    const hub = html.indexOf('<div id="hub"');
    expect(html.indexOf('id="name-reentry-section"')).toBeGreaterThan(hub);
    expect(html.indexOf('id="name-reentry-section"')).toBeLessThan(html.indexOf('aria-label="受付情報"'));
    expect(html).toMatch(/id="name-reentry-section"[^>]*hidden/);
  });
});
