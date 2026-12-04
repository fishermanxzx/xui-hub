import assert from 'node:assert/strict';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { backupBuffer } from '../backup';
import { addLine, createCustomer, deleteCustomer } from '../customers/repo';
import { apiRouter } from '../http/routes';
import { listOpLog } from '../oplog/log';
import { checkPanel } from '../panels/check';
import { deletePanel, getPanel } from '../panels/repo';
import { addPanel, fakePanels, memoryDb, relayXray, vlessInbound, type FakePanel } from '../testUtil';
import { hostOf, listVisits, microsOf, pruneVisits, syncVisits, type AccessEntry } from './repo';

const T0 = Date.UTC(2026, 11, 4, 8, 0, 0);
/** T0 之后第 sec 秒的一条日志 */
const entry = (sec: number, to: string, email = 'zhang'): AccessEntry => ({ DateTime: new Date(T0 + sec * 1000).toISOString(), ToAddress: to, Email: email });
const fake = (over: Partial<FakePanel> = {}): FakePanel => ({ inbounds: [vlessInbound(1, 443)], clients: [], xray: relayXray(), restarts: 0, ...over });

function setup() {
  const db = memoryDb();
  const panel = addPanel(db, 'a');
  const id = createCustomer(db, { name: '张三' });
  addLine(db, { customer_id: id, kind: 'direct', panel_id: panel.id, inbound_id: 1, inbound_remark: 'v1', protocol: 'vless', email: 'zhang' });
  return { db, panel, id };
}

test('解析:目标地址里取网站名,DNS 查询和认不出来的不要;时间精确到微秒', () => {
  assert.deepEqual(
    ['tcp:www.Example.com:443', 'udp:www.youtube.com:443', 'tcp:[2001:db8::1]:443', '198.51.100.7:80', 'udp:8.8.8.8:53', 'tcp:x', '', undefined].map(hostOf),
    ['www.example.com', 'www.youtube.com', '2001:db8::1', '198.51.100.7', null, null, null, null],
  );
  assert.equal(microsOf('2026-12-04T08:00:00.123456Z') - microsOf('2026-12-04T08:00:00.123Z'), 456);
  assert.equal(microsOf('2026-12-04T08:00:00Z'), T0 * 1000);
  assert.deepEqual([microsOf('0001-01-01T00:00:00Z'), microsOf(undefined), microsOf('x')], [0, 0, 0]);
});

test('记访问:同一小时同一网站合成一行,读过的不重复记,不是客户线路的不记;一轮特别多时按上限再读一次', async () => {
  const { db, panel, id } = setup();
  let log = [entry(1, 'tcp:a.com:443'), entry(2, 'tcp:a.com:443'), entry(3, 'tcp:b.com:443'), entry(4, 'tcp:c.com:443', 'someone')];
  const asked: number[] = [];
  const read = async (n: number) => (asked.push(n), log.slice(-n));
  const now = T0 + 2 * 3_600_000;
  const hosts = () => listVisits(db, id).rows.map((r) => [r.host, r.hits, r.last_at - T0, r.panel_name]);
  await syncVisits(db, panel.id, read, now);
  await syncVisits(db, panel.id, read, now);
  assert.deepEqual(hosts(), [['b.com', 1, 3000, 'a'], ['a.com', 2, 2000, 'a']]);
  // 下一个小时的另起一行
  log.push(entry(3601, 'tcp:a.com:443'));
  await syncVisits(db, panel.id, read, now);
  assert.deepEqual(hosts(), [['a.com', 1, 3_601_000, 'a'], ['b.com', 1, 3000, 'a'], ['a.com', 2, 2000, 'a']]);
  assert.deepEqual(listVisits(db, id, { q: ' B.com' }).rows.map((r) => r.host), ['b.com']);
  assert.deepEqual(asked, [1000, 1000, 1000]);

  log = Array.from({ length: 1500 }, (_, i) => entry(3700 + i / 1000, `tcp:h${i}.com:443`));
  await syncVisits(db, panel.id, read, now);
  assert.deepEqual(asked.slice(3), [1000, 10_000]);
  const first = listVisits(db, id);
  assert.deepEqual([first.rows.length, first.more, first.rows[0].host], [200, true, 'h1499.com']);
  assert.deepEqual([listVisits(db, id, { offset: 1400 }).rows.length, listVisits(db, id, { offset: 1400 }).more], [103, false]);
});

test('过期的删掉;删客户时他的记录一起删;删了面板还显示原来的名字;备份里不带访问记录', async () => {
  const { db, panel, id } = setup();
  await syncVisits(db, panel.id, async () => [entry(0, 'tcp:secret-site.example:443')], T0);
  const dir = mkdtempSync(join(tmpdir(), 'xh-'));
  try {
    const data = await backupBuffer(db);
    assert.ok(!data.includes('secret-site'));
    writeFileSync(join(dir, 'b.db'), data);
    const copy = new Database(join(dir, 'b.db'), { readonly: true });
    assert.deepEqual([copy.prepare('SELECT COUNT(*) AS n FROM visits').get(), copy.prepare('SELECT COUNT(*) AS n FROM customers').get()], [{ n: 0 }, { n: 1 }]);
    copy.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  deletePanel(db, panel.id, true);
  assert.equal(listVisits(db, id).rows[0].panel_name, 'a');
  pruneVisits(db, T0 + 6 * 86_400_000);
  assert.equal(listVisits(db, id).rows.length, 1);
  pruneVisits(db, T0 + 8 * 86_400_000);
  assert.equal(listVisits(db, id).rows.length, 0);

  const b = setup();
  await syncVisits(b.db, b.panel.id, async () => [entry(0, 'tcp:a.com:443')], T0);
  deleteCustomer(b.db, b.id);
  assert.deepEqual(b.db.prepare('SELECT COUNT(*) AS n FROM visits').get(), { n: 0 });
});

test('面板的日志状态跟着 3x-ui 走;在 xui-hub 开 / 关会写回面板并重启一次 Xray,已经是这个状态不重启,没改成就还是原来的', async () => {
  const { db, panel, id } = setup();
  const d = fake({ accessLog: [entry(1, 'tcp:a.com:443')] });
  const clientFor = fakePanels({ a: d });
  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter({ db, adminPassword: '', clientFor, subBaseUrl: '', subLogDays: 7 }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };
  const state = async () => (await checkPanel(db, getPanel(db, panel.id)!, clientFor(panel))).access_log;
  try {
    assert.equal(getPanel(db, panel.id)!.access_log, null);
    assert.equal(await state(), false);
    // 在 3x-ui 里改的,下次同步跟上
    d.xray.log = { access: '/var/log/x.log', loglevel: 'warning' };
    assert.equal(await state(), true);
    d.xray.log.access = 'none';
    assert.equal(await state(), false);

    const on = await call('PUT', `/panels/${panel.id}/access-log`, { enabled: true });
    assert.deepEqual([on.status, on.body.access_log, 'token' in on.body, d.restarts, d.xray.log], [200, true, false, 1, { access: './access.log', loglevel: 'warning' }]);
    await call('PUT', `/panels/${panel.id}/access-log`, { enabled: true });
    assert.equal(d.restarts, 1);
    assert.equal(listOpLog(db, {}).rows[0].summary, '开启面板「a」的访问日志');

    d.fail = { updateXray: '连接失败:超时' };
    assert.equal((await call('PUT', `/panels/${panel.id}/access-log`, { enabled: false })).status, 500);
    assert.equal(getPanel(db, panel.id)!.access_log, true);
    // 以 3x-ui 为准:那边刚被人关了,这边点开启又没成,记的是 3x-ui 现在的「关」
    d.xray.log.access = 'none';
    assert.equal((await call('PUT', `/panels/${panel.id}/access-log`, { enabled: true })).status, 500);
    assert.equal(getPanel(db, panel.id)!.access_log, false);
    d.xray.log.access = './access.log';
    d.fail = {};
    const off = await call('PUT', `/panels/${panel.id}/access-log`, { enabled: false });
    assert.deepEqual([off.body.access_log, d.xray.log.access, d.restarts], [false, 'none', 2]);
    assert.equal((await call('PUT', `/panels/${panel.id}/access-log`, {})).status, 400);

    const got = await call('GET', `/customers/${id}/visits?q=a.com`);
    assert.deepEqual([got.status, got.body.days, got.body.more], [200, 7, false]);
    assert.equal((await call('GET', '/customers/999/visits')).status, 400);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
