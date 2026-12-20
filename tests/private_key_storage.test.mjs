// V9: プロジェクト RSA 秘密鍵の保管場所を回帰化する。
//
// 親計画 V9: 「RSA 秘密鍵が localStorage 保持（XSS 時に露出）」
//   修正方針 = session 限定保持、CSP 強化で XSS 面を縮小、project-key fetch の頻度最小化
//
// 秘密鍵は sessionStorage のみ（タブを閉じれば消える）。localStorage には残さない。

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');

const KEY_CONSUMERS = ['js/admin.js', 'js/index.js', 'js/admin_stats.js', 'js/admin_settings.js'];

describe('the project private key never lives in localStorage (V9)', () => {
  it('config.js exposes a sessionStorage-backed key store', () => {
    const src = read('js/config.js');
    expect(src).toMatch(/const projectKeyStore = \{/);
    expect(src).toMatch(/sessionStorage\.setItem\(this\.KEY, value\)/);
    // set 時に旧 localStorage の値を消す
    expect(src).toMatch(/set\(value\)[\s\S]*?localStorage\.removeItem\(this\.KEY\)/);
  });

  it('never reads a key left in localStorage; it only deletes it', () => {
    const src = read('js/config.js');
    const getter = src.slice(src.indexOf('  get() {'), src.indexOf('  set(value) {'));
    expect(getter).not.toMatch(/localStorage\.getItem/);
    expect(getter).toMatch(/localStorage\.removeItem\(this\.KEY\)/);
    expect(getter).toMatch(/return sessionStorage\.getItem\(this\.KEY\)/);
  });

  it('session.clear() also clears the key from sessionStorage', () => {
    const src = read('js/config.js');
    expect(src).toMatch(/sessionStorage\.removeItem\('privateKeyJwk'\)/);
  });

  for (const file of KEY_CONSUMERS) {
    it(`${file}: reads/writes the key only through projectKeyStore`, () => {
      const src = read(file);
      // localStorage 経由の session ヘルパで秘密鍵を扱わない
      expect(src).not.toMatch(/session\.get\('privateKeyJwk'\)/);
      expect(src).not.toMatch(/session\.set\('privateKeyJwk'/);
      expect(src).not.toMatch(/localStorage\.(get|set)Item\(\s*'privateKeyJwk'/);
    });
  }

  it('the key is fetched only when absent (minimises project-key calls)', () => {
    const src = read('js/admin.js');
    const fn = src.slice(src.indexOf('async function ensureProjectPrivateKeyAvailable'));
    expect(fn).toMatch(/const existingText = projectKeyStore\.get\(\)/);
    expect(fn).toMatch(/if \(existingText\)/);          // 既にあれば再取得しない
    expect(fn).toMatch(/fetchProjectPrivateKey\(projectId\)/);
  });

  it('a key left in the tab from another project is neither used nor stored to this project', () => {
    const src = read('js/admin.js');
    const fn = src.slice(src.indexOf('async function ensureProjectPrivateKeyAvailable'), src.indexOf('// init() は admin_settings.js'));
    // 公開鍵と対になっているときだけ保存し、違えば捨ててサーバーから受け取る
    expect(fn).toMatch(/if \(privateKeyMatchesProject\(existing, publicKeyJwk\)\) \{\s*try \{\s*await CIQSupabaseAPI\.storeProjectPrivateKey/);
    expect(fn).toMatch(/projectKeyStore\.clear\(\);/);
    expect(fn).toMatch(/if \(!privateKeyMatchesProject\(privateKeyJwk, publicKeyJwk\)\)/);
    // 端末に残る「使えない」の印で、鍵を取りに行かなくなることはない
    expect(src).not.toMatch(/session\.set\('projectKeyFunctionUnavailable'/);
    expect(src).toMatch(/ensureProjectPrivateKeyAvailable\(project\.rsa_public_key\)/);
  });
});

describe('大会の鍵の作り直し（管理画面）', () => {
  const admin = read('js/admin.js');
  const html = read('admin.html');
  it('鍵が一致しない・保存されていないときだけ、作り直しの案内を出す', () => {
    expect(html).toMatch(/<div class="phase-block is-wide" id="project-key-repair" hidden>/);
    expect(admin).toMatch(/if \(e\?\.code === 'KEY_MISMATCH' \|\| e\?\.status === 404\)/);
  });
  it('新しい鍵の組はブラウザで作り、確認してから project-key の rotate に渡す', () => {
    const fn = admin.slice(admin.indexOf('async function rotateProjectKey'));
    expect(fn).toMatch(/await showConfirm\(/);
    expect(fn).toMatch(/AppCrypto\.generateRSAKeyPair\(\)/);
    expect(fn).toMatch(/CIQSupabaseAPI\.rotateProjectKey\(projectId, publicKeyJwk, privateKeyJwk\)/);
    expect(read('js/supabase_api.js')).toMatch(/action: 'rotate',/);
  });
});
