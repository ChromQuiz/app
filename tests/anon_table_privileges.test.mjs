// 匿名(anon)の表の権限は、公開ページが使うものだけ(202612160002)。本番での確認は security_live(CIQ_LIVE=1)と db_behavior.sql。
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const mig = readFileSync(resolve(import.meta.dirname, '../supabase/migrations/202612160002_revoke_anon_table_privileges.sql'), 'utf8');
const sql = mig.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');

describe('匿名の表の権限を、公開ページが使うものだけに戻す', () => {
  it('public のすべての表・シーケンスから、まず anon の権限を外す', () => {
    expect(sql).toMatch(/revoke all on all tables in schema public from anon;/);
    expect(sql).toMatch(/revoke all on all sequences in schema public from anon;/);
  });

  it('付け直すのは select だけで、4つの表に限る', () => {
    const grants = [...sql.matchAll(/grant ([\s\S]*?) on public\.([a-z_]+) to ([a-z_, ]+);/g)];
    expect(grants.map((g) => g[2]).sort()).toEqual(['project_members', 'projects', 'public_entry_list', 'public_project_settings']);
    for (const g of grants) {
      expect(g[1].trim().startsWith('select'), g[2]).toBe(true);
      expect(g[3].trim(), g[2]).toBe('anon');
    }
  });

  it('公開のエントリー一覧は、entry_id を出さない(列ごとの select)', () => {
    const list = sql.match(/grant select \(([\s\S]*?)\) on public\.public_entry_list to anon;/);
    expect(list).toBeTruthy();
    expect(list[1]).not.toMatch(/entry_id/);
  });

  it('これから作る表・シーケンスにも、anon の権限を自動で付けない', () => {
    expect(sql).toMatch(/alter default privileges for role postgres in schema public revoke all on tables from anon;/);
    expect(sql).toMatch(/alter default privileges for role postgres in schema public revoke all on sequences from anon;/);
  });

  it('authenticated・service_role の権限には触れない', () => {
    expect(sql).not.toMatch(/authenticated|service_role/);
  });
});
