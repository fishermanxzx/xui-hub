import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { PanelClient } from '../http/routes';
import { apiRouter } from '../http/routes';
import { listOpLog } from '../oplog/log';
import { addPanel, fakePanels, memoryDb, type FakePanel } from '../testUtil';
import { ConflictError, inspectPanelsVersions, PanelBatchUpgradeManager, type BatchUpgradeJob } from './batchUpgrade';
import { getPanel } from './repo';

function makeFake(): FakePanel {
  return { inbounds: [], clients: [], xray: { outbounds: [], routing: { rules: [] } }, restarts: 0 };
}

test('批量版本盘点:并发查多块面板,离线的不拖垮其它面板,Xray 版本去重并按新到旧排', async () => {
  const db = memoryDb();
  const hk = addPanel(db, 'hk');
  const jp = addPanel(db, 'jp');
  const down = addPanel(db, 'down');

  const data: Record<string, FakePanel> = {
    hk: { ...makeFake(), update: { channel: 'stable', current: '3.0.0', latest: '3.2.0', available: true } },
    jp: { ...makeFake(), update: { channel: 'stable', current: '3.2.0', latest: '3.2.0', available: false } },
    down: { ...makeFake(), fail: { serverStatus: '连接失败:timeout' } },
  };
  const base = fakePanels(data);
  const clientFor = (p: Parameters<typeof base>[0]): PanelClient => {
    const c = base(p);
    if (p.id === hk.id) {
      c.serverStatus = async () => ({ panelVersion: '3.0.0', xrayVersion: '25.1.1', xrayState: 'running', xrayError: '' });
      c.xrayVersions = async () => ['v25.1.1', 'v25.2.0'];
    }
    if (p.id === jp.id) {
      c.serverStatus = async () => ({ panelVersion: '3.2.0', xrayVersion: '25.3.0', xrayState: 'running', xrayError: '' });
      c.xrayVersions = async () => ['v25.3.0', 'v25.2.0'];
    }
    return c;
  };

  const res = await inspectPanelsVersions(db, clientFor);
  assert.equal(res.items.length, 3);
  const byId = new Map(res.items.map((x) => [x.panel_id, x]));
  assert.deepEqual(byId.get(hk.id)?.panel, { current: '3.0.0', latest: '3.2.0', update_available: true, channel: 'stable' });
  assert.equal(byId.get(jp.id)?.panel?.update_available, false);
  assert.equal(byId.get(down.id)?.panel, null);
  assert.match(byId.get(down.id)?.error ?? '', /timeout/);
  assert.deepEqual(res.xray_versions, ['v25.3.0', 'v25.2.0', 'v25.1.1']);
});

test('批量升级面板:限制并发、重启断连继续等、单台失败不中断其余、成功后同步数据库版本', async () => {
  const db = memoryDb();
  const a = addPanel(db, 'a');
  const b = addPanel(db, 'b');
  const c = addPanel(db, 'c');

  const data: Record<string, FakePanel> = { a: makeFake(), b: makeFake(), c: makeFake() };
  const base = fakePanels(data);
  let active = 0;
  let peak = 0;
  const polls = new Map<number, number>();
  const upgraded = new Set<number>();

  const clientFor = (p: Parameters<typeof base>[0]): PanelClient => {
    const cli = base(p);
    cli.serverStatus = async () => ({
      panelVersion: upgraded.has(p.id) ? '3.2.0' : '3.0.0',
      xrayVersion: '25.1.1',
      xrayState: 'running',
      xrayError: '',
    });
    cli.updatePanel = async () => {
      active++;
      peak = Math.max(peak, active);
      return `run-${p.id}`;
    };
    cli.updateStatus = async () => {
      const n = (polls.get(p.id) ?? 0) + 1;
      polls.set(p.id, n);
      if (p.id === a.id && n === 1) throw new Error('ECONNRESET');
      if (p.id === b.id) {
        active--;
        return { runId: `run-${p.id}`, state: 'failed', exitCode: 2 };
      }
      if (n < 2) return { runId: `run-${p.id}`, state: 'pending', exitCode: 0 };
      upgraded.add(p.id);
      active--;
      return { runId: `run-${p.id}`, state: 'success', exitCode: 0 };
    };
    return cli;
  };

  let finishedJob: BatchUpgradeJob | null = null;
  const mgr = new PanelBatchUpgradeManager(db, clientFor, {
    concurrency: 2,
    panelPollMs: 5,
    panelPollAttempts: 10,
    onFinish: (job) => {
      finishedJob = job;
    },
  });

  const started = mgr.start({ kind: 'panel', panel_ids: [a.id, b.id, c.id] });
  assert.equal(started.status, 'running');
  // 已有任务在跑时再启动应冲突
  assert.throws(() => mgr.start({ kind: 'panel', panel_ids: [a.id] }), ConflictError);

  await mgr.waitForIdle();
  assert.ok(peak <= 2, `peak concurrency ${peak} should be <= 2`);
  const done = mgr.latest()!;
  assert.equal(done.status, 'done');
  assert.ok(finishedJob);
  const byId = new Map(done.items.map((x) => [x.panel_id, x]));
  assert.equal(byId.get(a.id)?.status, 'success');
  assert.equal(byId.get(a.id)?.before_version, '3.0.0');
  assert.equal(byId.get(a.id)?.after_version, '3.2.0');
  assert.equal(byId.get(b.id)?.status, 'failed');
  assert.match(byId.get(b.id)?.error ?? '', /退出码 2/);
  assert.equal(byId.get(c.id)?.status, 'success');
  // 数据库记录已刷新为新版本
  assert.equal(getPanel(db, a.id)?.panel_version, '3.2.0');
  assert.equal(getPanel(db, c.id)?.panel_version, '3.2.0');
});

test('批量切换 Xray:已是目标版本自动跳过,其余下载切换并校验结果', async () => {
  const db = memoryDb();
  const same = addPanel(db, 'same');
  const old = addPanel(db, 'old');
  const broken = addPanel(db, 'broken');

  const data: Record<string, FakePanel> = { same: makeFake(), old: makeFake(), broken: makeFake() };
  const base = fakePanels(data);
  const installed: number[] = [];
  const xrayVer = new Map<number, string>([
    [same.id, '25.3.0'],
    [old.id, '25.1.1'],
    [broken.id, '25.1.1'],
  ]);

  const clientFor = (p: Parameters<typeof base>[0]): PanelClient => {
    const cli = base(p);
    cli.serverStatus = async () => ({
      panelVersion: '3.1.0',
      xrayVersion: xrayVer.get(p.id) ?? '25.1.1',
      xrayState: 'running',
      xrayError: '',
    });
    cli.installXray = async (v) => {
      installed.push(p.id);
      if (p.id === old.id) xrayVer.set(p.id, v.replace(/^v/, ''));
      // broken 不更新版本号,用来测校验失败
    };
    return cli;
  };

  const mgr = new PanelBatchUpgradeManager(db, clientFor, {
    concurrency: 2,
    xrayPollMs: 5,
    xrayPollAttempts: 3,
  });
  mgr.start({ kind: 'xray', panel_ids: [same.id, old.id, broken.id], version: 'v25.3.0' });
  await mgr.waitForIdle();

  const done = mgr.latest()!;
  const byId = new Map(done.items.map((x) => [x.panel_id, x]));
  assert.equal(byId.get(same.id)?.status, 'skipped');
  assert.equal(installed.includes(same.id), false);
  assert.equal(byId.get(old.id)?.status, 'success');
  assert.equal(byId.get(old.id)?.after_version, '25.3.0');
  assert.equal(getPanel(db, old.id)?.xray_version, '25.3.0');
  assert.equal(byId.get(broken.id)?.status, 'failed');
  assert.match(byId.get(broken.id)?.error ?? '', /切换没有生效/);
});

test('中止剩余:pending 面板标 skipped,正在跑的面板正常完成', async () => {
  const db = memoryDb();
  const p1 = addPanel(db, 'p1');
  const p2 = addPanel(db, 'p2');
  const p3 = addPanel(db, 'p3');

  const data: Record<string, FakePanel> = { p1: makeFake(), p2: makeFake(), p3: makeFake() };
  const base = fakePanels(data);
  let releaseFirst!: () => void;
  let p1Entered!: () => void;
  const p1EnteredP = new Promise<void>((r) => (p1Entered = r));
  const p1Block = new Promise<void>((r) => (releaseFirst = r));
  const called: number[] = [];

  const clientFor = (p: Parameters<typeof base>[0]): PanelClient => {
    const cli = base(p);
    cli.updatePanel = async () => {
      called.push(p.id);
      if (p.id === p1.id) {
        p1Entered();
        await p1Block;
      }
      return `run-${p.id}`;
    };
    cli.updateStatus = async () => ({ runId: `run-${p.id}`, state: 'success', exitCode: 0 });
    return cli;
  };

  const mgr = new PanelBatchUpgradeManager(db, clientFor, { concurrency: 1, panelPollMs: 5, panelPollAttempts: 5 });
  const job = mgr.start({ kind: 'panel', panel_ids: [p1.id, p2.id, p3.id] });
  await p1EnteredP;
  const afterCancel = mgr.cancel(job.id);
  assert.equal(afterCancel.cancelled, true);
  assert.equal(afterCancel.items[1].status, 'skipped');
  assert.equal(afterCancel.items[2].status, 'skipped');

  releaseFirst();
  await mgr.waitForIdle();
  const done = mgr.latest()!;
  assert.equal(done.items[0].status, 'success');
  assert.equal(done.items[1].status, 'skipped');
  assert.equal(done.items[2].status, 'skipped');
  assert.deepEqual(called, [p1.id]);
});

test('HTTP 接口 + 操作日志:盘点、参数校验、409 冲突、完成汇总写入 oplog', async () => {
  const db = memoryDb();
  const p1 = addPanel(db, 'hk1');
  const data: Record<string, FakePanel> = {
    hk1: { ...makeFake(), update: { channel: 'stable', current: '3.0.0', latest: '3.1.0', available: true } },
  };
  let finishResolve!: () => void;
  const finished = new Promise<void>((r) => (finishResolve = r));

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    apiRouter({
      db,
      adminPassword: '',
      clientFor: fakePanels(data),
      subBaseUrl: '',
      subLogDays: 7,
      batchUpgrade: {
        panelPollMs: 5,
        panelPollAttempts: 5,
        onFinish: () => finishResolve(),
      },
    }),
  );
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as any };
  };

  try {
    const v = await call('GET', '/panels/versions');
    assert.equal(v.status, 200);
    assert.equal(v.body.items.length, 1);
    assert.deepEqual(v.body.xray_versions, ['v25.1.1']);

    assert.equal((await call('POST', '/panels/batch-upgrade', { kind: 'bad', panel_ids: [p1.id] })).status, 400);
    assert.equal((await call('POST', '/panels/batch-upgrade', { kind: 'panel', panel_ids: [] })).status, 400);
    assert.equal((await call('POST', '/panels/batch-upgrade', { kind: 'xray', panel_ids: [p1.id], version: 'bad' })).status, 400);

    const started = await call('POST', '/panels/batch-upgrade', { kind: 'panel', panel_ids: [p1.id] });
    assert.equal(started.status, 200);
    assert.equal(started.body.job.status, 'running');

    await finished;
    const latest = await call('GET', '/panels/batch-upgrade');
    assert.equal(latest.status, 200);
    assert.equal(latest.body.job.status, 'done');
    assert.equal(latest.body.job.items[0].status, 'success');

    const logs = listOpLog(db, { limit: 10 }).rows;
    assert.ok(logs.some((l) => l.summary.includes('发起批量升级面板 3x-ui') && l.summary.includes('hk1')));
    assert.ok(logs.some((l) => l.summary.includes('批量升级面板 3x-ui 完成') && l.summary.includes('1 成功')));
  } finally {
    await new Promise((r) => server.close(r));
  }
});
