import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { MIGRATIONS, getMeta, openDb, setMeta } from './db';
import { createCustomer, deleteCustomer } from './customers/repo';
import { createPanel, deletePanel } from './panels/repo';
import { createSocks, deleteSocks } from './socks/repo';

/** 一个测完就删的临时库文件(放在还不存在的子目录里) */
function tempFile(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'xuihub-db-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'data', 'hub.db');
}

const version = (db: Database.Database) => db.pragma('user_version', { simple: true });

test('新库:目录自己建(只有自己能进),迁移跑到最新,外键开着;再打开不重复迁移,数据还在', (t) => {
  const file = tempFile(t);
  let db = openDb(file);
  assert.equal(statSync(dirname(file)).mode & 0o777, 0o700);
  assert.equal(version(db), MIGRATIONS.length);
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1);
  assert.equal(db.pragma('journal_mode', { simple: true }), 'wal');
  setMeta(db, 'k', 'v');
  db.close();

  db = openDb(file);
  assert.equal(version(db), MIGRATIONS.length);
  assert.equal(getMeta(db, 'k'), 'v');
  db.close();
});

test('从没有订阅的旧版本升级:只补跑后面的迁移,老客户各补一个不重复的订阅 token,原有数据不动', (t) => {
  const file = tempFile(t);
  mkdirSync(dirname(file), { recursive: true });
  const before = MIGRATIONS.findIndex((m) => m.includes('ADD COLUMN sub_token'));
  assert.ok(before > 0);
  const old = new Database(file);
  for (const sql of MIGRATIONS.slice(0, before)) old.exec(sql);
  old.pragma(`user_version = ${before}`);
  const add = old.prepare('INSERT INTO customers (name, remark, quota_bytes, expire_at, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)');
  add.run('张三', '老客户', 1000, 0);
  add.run('李四', '', 0, 99);
  old.close();

  const db = openDb(file);
  assert.equal(version(db), MIGRATIONS.length);
  const rows = db.prepare('SELECT name, remark, quota_bytes, expire_at, sub_token FROM customers ORDER BY id').all() as any[];
  assert.deepEqual(rows.map((r) => [r.name, r.remark, r.quota_bytes, r.expire_at]), [['张三', '老客户', 1000, 0], ['李四', '', 0, 99]]);
  assert.ok(rows.every((r) => /^[0-9a-f]{36}$/.test(r.sub_token)));
  assert.notEqual(rows[0].sub_token, rows[1].sub_token);
  // token 不许重复
  assert.throws(() => db.prepare('INSERT INTO customers (name, sub_token, created_at, updated_at) VALUES (?, ?, 1, 1)').run('王五', rows[0].sub_token), /UNIQUE/);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM sub_fetches').get() as { n: number }).n, 0);
  db.close();
});

test('升级到「连续失败才算掉线」:已经连不上的面板记成发过「连不上」,恢复时照常发「恢复」;好的面板不动', (t) => {
  const file = tempFile(t);
  mkdirSync(dirname(file), { recursive: true });
  const before = MIGRATIONS.findIndex((m) => m.includes('ADD COLUMN check_fail_count'));
  assert.ok(before > 0);
  const old = new Database(file);
  for (const sql of MIGRATIONS.slice(0, before)) old.exec(sql);
  old.pragma(`user_version = ${before}`);
  const add = old.prepare('INSERT INTO panels (name, base_url, token, created_at, checked_at, check_ok_at, check_error) VALUES (?, ?, ?, 1, ?, ?, ?)');
  add.run('up', 'https://up.example', 't', 500, 500, null);
  add.run('down', 'https://down.example', 't', 900, 300, '连接超时');
  add.run('never', 'https://never.example', 't', 900, null, '连接超时');
  old.close();

  const db = openDb(file);
  assert.equal(version(db), MIGRATIONS.length);
  const rows = db.prepare('SELECT name, check_fail_count, check_fail_since FROM panels ORDER BY id').all() as any[];
  assert.deepEqual(rows.map((r) => [r.name, r.check_fail_count, r.check_fail_since]), [['up', 0, null], ['down', 1, 300], ['never', 1, 900]]);
  assert.deepEqual(db.prepare('SELECT key, at FROM notified ORDER BY key').all(), [{ key: 'panel_down:2', at: 300 }, { key: 'panel_down:3', at: 900 }]);
  db.close();
});

test('升级到 SOCKS 后台测试:之前测不通的算连续失败 1 次(还没发过通知),测通过的记下上次通的时间', (t) => {
  const file = tempFile(t);
  mkdirSync(dirname(file), { recursive: true });
  const before = MIGRATIONS.findIndex((m) => m.includes('socks_proxies ADD COLUMN check_fail_count'));
  assert.ok(before > 0);
  const old = new Database(file);
  for (const sql of MIGRATIONS.slice(0, before)) old.exec(sql);
  old.pragma(`user_version = ${before}`);
  const add = old.prepare('INSERT INTO socks_proxies (name, host, port, created_at, updated_at, check_at, check_ok) VALUES (?, ?, 1080, 1, 1, ?, ?)');
  add.run('ok', 'a.example', 500, 1);
  add.run('bad', 'b.example', 700, 0);
  add.run('never', 'c.example', null, null);
  old.close();

  const db = openDb(file);
  assert.equal(version(db), MIGRATIONS.length);
  const rows = db.prepare('SELECT name, check_ok_at, check_fail_count, check_fail_since FROM socks_proxies ORDER BY id').all() as any[];
  assert.deepEqual(rows.map((r) => [r.name, r.check_ok_at, r.check_fail_count, r.check_fail_since]), [['ok', 500, 0, null], ['bad', null, 1, 700], ['never', null, 0, null]]);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM notified').get() as { n: number }).n, 0);
  db.close();
});

test('meta:没存过返回 undefined,重复写是覆盖', () => {
  const db = openDb(':memory:');
  assert.equal(getMeta(db, 'k'), undefined);
  setMeta(db, 'k', 'a');
  setMeta(db, 'k', 'b');
  assert.equal(getMeta(db, 'k'), 'b');
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM meta WHERE key = 'k'").get() as { n: number }).n, 1);
});

test('客户 / 面板的 id 不复用:删掉最新的再建,拿新号;升级时把只剩记录的旧 id 也算上', () => {
  const db = openDb(':memory:');
  const a = createCustomer(db, { name: 'a' });
  const b = createCustomer(db, { name: 'b' });
  deleteCustomer(db, b);
  const c = createCustomer(db, { name: 'c' });
  assert.deepEqual([a, b, c], [1, 2, 3]);
  // 写错的不占号
  assert.throws(() => createCustomer(db, { name: '' }));
  assert.equal(createCustomer(db, { name: 'd' }), 4);
  const p1 = createPanel(db, { name: 'p1', base_url: 'https://p1.example:2053/x', token: 't' });
  deletePanel(db, p1.id);
  assert.equal(createPanel(db, { name: 'p2', base_url: 'https://p2.example:2053/x', token: 't' }).id, p1.id + 1);

  // 从迁移 24 升上来:客户 7 已经删了、只剩收款记录,新客户不能再是 7
  const old = new Database(':memory:');
  for (let i = 0; i < 24; i++) old.exec(MIGRATIONS[i]);
  old.pragma('user_version = 24');
  old.prepare("INSERT INTO customers (id, name, sub_token, created_at, updated_at) VALUES (6, 'x', 'tok6', 0, 0)").run();
  old.prepare("INSERT INTO payments (customer_id, customer_name, amount, paid_at, created_at) VALUES (7, 'gone', 9, 0, 0)").run();
  old.prepare("INSERT INTO traffic_daily (day, panel_id, email, customer_id, up, down) VALUES ('2026-11-01', 5, 'e', 6, 1, 1)").run();
  for (let i = 24; i < MIGRATIONS.length; i++) old.exec(MIGRATIONS[i]);
  assert.equal(createCustomer(old as any, { name: 'new' }), 8);
  assert.equal(createPanel(old as any, { name: 'p', base_url: 'https://p.example:2053/x', token: 't' }).id, 6);
});

test('迁移 29:倍率搬到面板上;客户上原来的倍率不再用,已经结转的流量按当时客户的倍率折成计费用量存下', () => {
  const old = new Database(':memory:');
  const last = 28; // 迁移 29 在数组里是第 28 个
  for (let i = 0; i < last; i++) old.exec(MIGRATIONS[i]);
  old.pragma(`user_version = ${last}`);
  old.prepare("INSERT INTO customers (id, name, sub_token, created_at, updated_at, traffic_ratio, carried_up, carried_down) VALUES (1, 'x', 'tok1', 0, 0, 1.2, 100, 200)").run();
  old.prepare("INSERT INTO customers (id, name, sub_token, created_at, updated_at) VALUES (2, 'y', 'tok2', 0, 0)").run();
  old.prepare("INSERT INTO panels (id, name, base_url, token, created_at) VALUES (1, 'p', 'https://p.example:2053/x', 't', 0)").run();
  old.exec(MIGRATIONS[last]);
  assert.deepEqual(old.prepare('SELECT id, carried_used_up, carried_used_down FROM customers ORDER BY id').all(), [
    { id: 1, carried_used_up: 120, carried_used_down: 240 },
    { id: 2, carried_used_up: 0, carried_used_down: 0 },
  ]);
  assert.equal((old.prepare('SELECT traffic_ratio FROM panels WHERE id = 1').get() as { traffic_ratio: number }).traffic_ratio, 1);
});

test('迁移 31:账本记录加上关联(老记录都是没关联);SOCKS 的 id 从升级时最大的往上数,删掉最新的再建也不复用', () => {
  const old = new Database(':memory:');
  const last = 30; // 迁移 31 在数组里是第 30 个
  for (let i = 0; i < last; i++) old.exec(MIGRATIONS[i]);
  old.pragma(`user_version = ${last}`);
  old.prepare("INSERT INTO socks_proxies (id, name, host, port, created_at, updated_at) VALUES (3, 's', 'h', 1, 0, 0)").run();
  old.prepare("INSERT INTO ledger_entries (kind, amount, at, created_at) VALUES ('expense', 5, 1, 1)").run();
  old.exec(MIGRATIONS[last]);
  assert.deepEqual(old.prepare('SELECT customer_id, customer_name, panel_id, panel_name, socks_id, socks_name FROM ledger_entries').get(), { customer_id: null, customer_name: '', panel_id: null, panel_name: '', socks_id: null, socks_name: '' });
  const a = createSocks(old as any, { name: 'a', address: '1.2.3.4:1' });
  assert.equal(a, 4);
  deleteSocks(old as any, a);
  assert.equal(createSocks(old as any, { name: 'b', address: '1.2.3.4:2' }), 5);
});

test('迁移 37:线路加上自己的倍率,老线路都是跟着面板(NULL)', () => {
  const old = new Database(':memory:');
  const last = 36; // 迁移 37 在数组里是第 36 个
  for (let i = 0; i < last; i++) old.exec(MIGRATIONS[i]);
  old.pragma(`user_version = ${last}`);
  old.prepare("INSERT INTO customers (id, name, sub_token, created_at, updated_at) VALUES (1, 'x', 'tok1', 0, 0)").run();
  old.prepare("INSERT INTO panels (id, name, base_url, token, created_at) VALUES (1, 'p', 'https://p.example:2053/x', 't', 0)").run();
  old.prepare("INSERT INTO lines (id, customer_id, kind, panel_id, inbound_id, inbound_remark, protocol, email, created_at) VALUES (1, 1, 'direct', 1, 1, '', 'vless', 'e', 0)").run();
  old.exec(MIGRATIONS[last]);
  assert.deepEqual(old.prepare('SELECT traffic_ratio FROM lines').get(), { traffic_ratio: null });
});

test('迁移 38:客户加上分流规则,老客户都是没配(空串)', () => {
  const old = new Database(':memory:');
  const last = 37; // 迁移 38 在数组里是第 37 个
  for (let i = 0; i < last; i++) old.exec(MIGRATIONS[i]);
  old.pragma(`user_version = ${last}`);
  old.prepare("INSERT INTO customers (id, name, sub_token, created_at, updated_at) VALUES (1, 'x', 'tok1', 0, 0)").run();
  old.exec(MIGRATIONS[last]);
  assert.deepEqual(old.prepare('SELECT sub_rules FROM customers').get(), { sub_rules: '' });
});

test('迁移 39:客户加上暂停时间,老客户都是没暂停(0)', () => {
  const old = new Database(':memory:');
  const last = 38; // 迁移 39 在数组里是第 38 个
  for (let i = 0; i < last; i++) old.exec(MIGRATIONS[i]);
  old.pragma(`user_version = ${last}`);
  old.prepare("INSERT INTO customers (id, name, sub_token, created_at, updated_at) VALUES (1, 'x', 'tok1', 0, 0)").run();
  old.exec(MIGRATIONS[last]);
  assert.deepEqual(old.prepare('SELECT paused_at FROM customers').get(), { paused_at: 0 });
});

test('迁移 40:线路加上不计流量,老线路都是计流量(0)', () => {
  const old = new Database(':memory:');
  const last = 39; // 迁移 40 在数组里是第 39 个
  for (let i = 0; i < last; i++) old.exec(MIGRATIONS[i]);
  old.pragma(`user_version = ${last}`);
  old.prepare("INSERT INTO customers (id, name, sub_token, created_at, updated_at) VALUES (1, 'x', 'tok1', 0, 0)").run();
  old.prepare("INSERT INTO panels (id, name, base_url, token, created_at) VALUES (1, 'p', 'https://p.example:2053/x', 't', 0)").run();
  old.prepare("INSERT INTO lines (id, customer_id, kind, panel_id, inbound_id, inbound_remark, protocol, email, created_at) VALUES (1, 1, 'direct', 1, 1, '', 'vless', 'e', 0)").run();
  old.exec(MIGRATIONS[last]);
  assert.equal(MIGRATIONS.length, 40);
  assert.deepEqual(old.prepare('SELECT uncounted FROM lines').get(), { uncounted: 0 });
});
