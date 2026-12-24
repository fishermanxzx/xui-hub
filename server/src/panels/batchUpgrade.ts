// 面板批量版本盘点与后台滚动升级(3x-ui 面板自身升级 / 切换 Xray 内核版本)。
// 任务在服务端内存里按固定并发滚动执行:关掉页面或刷新不影响进度,随时查最新任务即可续看。

import { randomUUID } from 'node:crypto';
import type { DB } from '../db';
import type { PanelClient } from '../http/routes';
import { errorText, mapLimit, panelKey, serial, using } from '../util';
import { checkPanel } from './check';
import { getPanel, InputError, listPanels, type Panel } from './repo';

/** 已有批量升级任务在跑时抛出,路由层转成 HTTP 409 */
export class ConflictError extends Error {}

export type BatchUpgradeKind = 'panel' | 'xray';
export type BatchUpgradeJobStatus = 'running' | 'done';
export type BatchUpgradeItemStatus = 'pending' | 'running' | 'restarting' | 'success' | 'failed' | 'skipped';

export interface BatchPanelVersionItem {
  panel_id: number;
  panel_name: string;
  panel: { current: string; latest: string | null; update_available: boolean; channel: string | null } | null;
  xray: { current: string; state: string; error: string; available: string[] } | null;
  error: string;
}

export interface BatchVersionsResult {
  items: BatchPanelVersionItem[];
  /** 所有在线面板汇总出的可选 Xray 版本(新的在前) */
  xray_versions: string[];
}

export interface BatchUpgradeItem {
  panel_id: number;
  panel_name: string;
  status: BatchUpgradeItemStatus;
  before_version: string;
  after_version: string;
  run_id?: string;
  error: string;
  started_at: number | null;
  finished_at: number | null;
}

export interface BatchUpgradeJob {
  id: string;
  kind: BatchUpgradeKind;
  /** kind = 'xray' 时为目标版本号(如 v25.1.1);kind = 'panel' 时为空 */
  target_version: string;
  status: BatchUpgradeJobStatus;
  cancelled: boolean;
  concurrency: number;
  created_at: number;
  finished_at: number | null;
  actor: string;
  items: BatchUpgradeItem[];
}

export interface BatchUpgradeOptions {
  /** 同时升级几块面板(默认 2,避免所有节点一起重启) */
  concurrency?: number;
  /** 面板升级轮询间隔 / 次数(默认 5 秒 × 60 次 = 5 分钟) */
  panelPollMs?: number;
  panelPollAttempts?: number;
  /** Xray 切换轮询间隔 / 次数(默认 2 秒 × 45 次 = 90 秒) */
  xrayPollMs?: number;
  xrayPollAttempts?: number;
  /** 任务全部收尾时回调(用来补记操作日志汇总) */
  onFinish?: (job: BatchUpgradeJob, meta: { actor: string; ip: string }) => void;
}

const XRAY_VERSION_RE = /^v?\d+\.\d+\.\d+$/;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 比较形如 v25.1.1 / 25.1.1 的版本号,新的排前面 */
function compareVersionsDesc(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map(Number);
  const pb = b.replace(/^v/i, '').split('.').map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = Number.isFinite(pa[i]) ? pa[i] : -1;
    const nb = Number.isFinite(pb[i]) ? pb[i] : -1;
    if (na !== nb) return nb - na;
  }
  return b.localeCompare(a);
}

/** 并发盘点所有面板的 3x-ui 版本、可升级状态和 Xray 版本 */
export async function inspectPanelsVersions(
  db: DB,
  clientFor: (panel: Panel) => PanelClient,
  opts: { concurrency?: number } = {},
): Promise<BatchVersionsResult> {
  const panels = listPanels(db);
  const items = await mapLimit(panels, opts.concurrency ?? 6, async (panel): Promise<BatchPanelVersionItem> => {
    try {
      return await using(clientFor(panel), async (client) => {
        const [status, update, versions] = await Promise.all([
          client.serverStatus(),
          client.panelUpdateInfo(),
          client.xrayVersions().catch(() => [] as string[]),
        ]);
        return {
          panel_id: panel.id,
          panel_name: panel.name,
          panel: {
            current: status.panelVersion,
            latest: update?.latest ?? null,
            update_available: update?.available ?? false,
            channel: update?.channel ?? null,
          },
          xray: {
            current: status.xrayVersion,
            state: status.xrayState,
            error: status.xrayError,
            available: versions,
          },
          error: '',
        };
      });
    } catch (e) {
      return { panel_id: panel.id, panel_name: panel.name, panel: null, xray: null, error: errorText(e) };
    }
  });
  const versionSet = new Set<string>();
  for (const item of items) {
    for (const v of item.xray?.available ?? []) if (v) versionSet.add(v);
  }
  const xray_versions = [...versionSet].sort(compareVersionsDesc);
  return { items, xray_versions };
}

interface InternalJob extends BatchUpgradeJob {
  ip: string;
}

function cloneJob(job: InternalJob): BatchUpgradeJob {
  const { ip: _ip, ...pub } = job;
  return { ...pub, items: pub.items.map((item) => ({ ...item })) };
}

export class PanelBatchUpgradeManager {
  private current: InternalJob | null = null;
  private runningPromise: Promise<void> | null = null;
  private readonly concurrency: number;
  private readonly panelPollMs: number;
  private readonly panelPollAttempts: number;
  private readonly xrayPollMs: number;
  private readonly xrayPollAttempts: number;
  private readonly onFinish?: (job: BatchUpgradeJob, meta: { actor: string; ip: string }) => void;

  constructor(
    private readonly db: DB,
    private readonly clientFor: (panel: Panel) => PanelClient,
    opts: BatchUpgradeOptions = {},
  ) {
    this.concurrency = Math.max(1, Math.min(5, Math.floor(opts.concurrency ?? 2)));
    this.panelPollMs = opts.panelPollMs ?? 5000;
    this.panelPollAttempts = opts.panelPollAttempts ?? 60;
    this.xrayPollMs = opts.xrayPollMs ?? 2000;
    this.xrayPollAttempts = opts.xrayPollAttempts ?? 45;
    this.onFinish = opts.onFinish;
  }

  /** 当前正在跑的,或最近一次完成的任务 */
  latest(): BatchUpgradeJob | null {
    return this.current ? cloneJob(this.current) : null;
  }

  /** 测试用:等待当前后台任务完全结束 */
  async waitForIdle(): Promise<void> {
    if (this.runningPromise) await this.runningPromise;
  }

  start(input: { kind: unknown; panel_ids: unknown; version?: unknown; actor?: string; ip?: string }): BatchUpgradeJob {
    if (this.current?.status === 'running') throw new ConflictError('已有批量升级任务正在进行中，请等待完成或中止后再试');
    const kind = input.kind;
    if (kind !== 'panel' && kind !== 'xray') throw new InputError('升级类型要是 panel 或 xray');
    if (!Array.isArray(input.panel_ids) || !input.panel_ids.length) throw new InputError('至少选一块面板');
    const seen = new Set<number>();
    const panels: Panel[] = [];
    for (const raw of input.panel_ids) {
      const id = Number(raw);
      if (!Number.isInteger(id) || id <= 0) throw new InputError('面板 id 不合法');
      if (seen.has(id)) continue;
      seen.add(id);
      const panel = getPanel(this.db, id);
      if (!panel) throw new InputError(`面板 #${id} 不存在`);
      panels.push(panel);
    }
    let targetVersion = '';
    if (kind === 'xray') {
      targetVersion = String(input.version ?? '').trim();
      if (!XRAY_VERSION_RE.test(targetVersion)) throw new InputError('Xray 版本号不合法');
    }

    const job: InternalJob = {
      id: randomUUID(),
      kind,
      target_version: targetVersion,
      status: 'running',
      cancelled: false,
      concurrency: this.concurrency,
      created_at: Date.now(),
      finished_at: null,
      actor: input.actor || '后台',
      ip: input.ip || '',
      items: panels.map((p) => ({
        panel_id: p.id,
        panel_name: p.name,
        status: 'pending',
        before_version: kind === 'panel' ? (p.panel_version ?? '') : (p.xray_version ?? ''),
        after_version: '',
        error: '',
        started_at: null,
        finished_at: null,
      })),
    };
    this.current = job;
    this.runningPromise = this.run(job);
    return cloneJob(job);
  }

  /** 中止尚未开始的面板;已经开始升级的面板照常等到收尾,避免中途打断造成未知状态 */
  cancel(jobId: string): BatchUpgradeJob {
    if (!this.current || this.current.id !== jobId) throw new InputError('批量升级任务不存在');
    if (this.current.status === 'running') {
      this.current.cancelled = true;
      const now = Date.now();
      for (const item of this.current.items) {
        if (item.status === 'pending') {
          item.status = 'skipped';
          item.error = '已取消';
          item.finished_at = now;
        }
      }
    }
    return cloneJob(this.current);
  }

  private async run(job: InternalJob): Promise<void> {
    try {
      await mapLimit(job.items, job.concurrency, async (item) => {
        if (job.cancelled || item.status !== 'pending') {
          if (item.status === 'pending') {
            item.status = 'skipped';
            item.error = '已取消';
            item.finished_at = Date.now();
          }
          return;
        }
        item.status = 'running';
        item.started_at = Date.now();
        try {
          await serial(panelKey(item.panel_id), async () => {
            const panel = getPanel(this.db, item.panel_id);
            if (!panel) throw new Error('面板已被删除');
            if (job.kind === 'panel') await this.upgradeOnePanel(panel, item);
            else await this.installOneXray(panel, job.target_version, item);
          });
        } catch (e) {
          item.status = 'failed';
          item.error = errorText(e);
        } finally {
          if (item.finished_at == null) item.finished_at = Date.now();
        }
      });
    } finally {
      job.status = 'done';
      job.finished_at = Date.now();
      try {
        this.onFinish?.(cloneJob(job), { actor: job.actor, ip: job.ip });
      } catch (e) {
        console.error('记录批量升级完成日志失败:', e);
      }
    }
  }

  private async upgradeOnePanel(panel: Panel, item: BatchUpgradeItem): Promise<void> {
    await using(this.clientFor(panel), async (client) => {
      const before = await client.serverStatus().catch(() => null);
      if (before?.panelVersion) item.before_version = before.panelVersion;
      const runId = await client.updatePanel();
      item.run_id = runId;
      let done = false;
      for (let i = 0; i < this.panelPollAttempts; i++) {
        await sleep(this.panelPollMs);
        let st;
        try {
          st = await client.updateStatus();
        } catch {
          item.status = 'restarting';
          continue;
        }
        if (st.runId === runId && st.state === 'success') {
          done = true;
          break;
        }
        if (st.runId === runId && st.state === 'failed') {
          throw new Error(`升级失败(退出码 ${st.exitCode})`);
        }
        item.status = 'running';
      }
      if (!done) throw new Error('等待面板升级结果超时');
    });
    const after = await checkPanel(this.db, panel, this.clientFor(panel));
    item.after_version = after.panel_version ?? '';
    item.status = 'success';
  }

  private async installOneXray(panel: Panel, version: string, item: BatchUpgradeItem): Promise<void> {
    const clean = version.replace(/^v/, '');
    let skipped = false;
    await using(this.clientFor(panel), async (client) => {
      const before = await client.serverStatus().catch(() => null);
      if (before?.xrayVersion) item.before_version = before.xrayVersion;
      if (before && before.xrayState === 'running' && before.xrayVersion === clean) {
        item.after_version = before.xrayVersion;
        item.status = 'skipped';
        item.error = '已是目标版本';
        skipped = true;
        return;
      }
      await client.installXray(version);
      item.status = 'restarting';
      for (let i = 0; i < this.xrayPollAttempts; i++) {
        await sleep(this.xrayPollMs);
        const st = await client.serverStatus().catch(() => null);
        if (st?.xrayState === 'running' && st.xrayVersion === clean) return;
      }
    });
    if (skipped) return;
    const after = await checkPanel(this.db, panel, this.clientFor(panel));
    if (after.xray_state !== 'running') throw new Error(`Xray 没有回到运行状态(${after.xray_state ?? '未知'})`);
    if (after.xray_version !== clean) throw new Error(`Xray 仍是 ${after.xray_version || '未知'},切换没有生效`);
    item.after_version = after.xray_version ?? clean;
    item.status = 'success';
  }
}

/** 生成批量升级结束后的操作日志摘要 */
export function summarizeBatchUpgrade(job: BatchUpgradeJob): { summary: string; ok: boolean; error: string } {
  const title = job.kind === 'panel' ? '批量升级面板 3x-ui 完成' : `批量切换面板 Xray → ${job.target_version} 完成`;
  const okItems = job.items.filter((i) => i.status === 'success');
  const failedItems = job.items.filter((i) => i.status === 'failed');
  const skippedItems = job.items.filter((i) => i.status === 'skipped');
  const counts = [
    okItems.length ? `${okItems.length} 成功` : '',
    failedItems.length ? `${failedItems.length} 失败` : '',
    skippedItems.length ? `${skippedItems.length} 跳过` : '',
  ]
    .filter(Boolean)
    .join('、');
  const failDetail = failedItems
    .slice(0, 5)
    .map((i) => `「${i.panel_name}」${i.error}`)
    .join(';');
  const suffix = failedItems.length > 5 ? ` 等 ${failedItems.length} 块` : '';
  return {
    summary: `${title}:${counts || '无变更'}${job.cancelled ? '(已中止剩余)' : ''}`,
    ok: failedItems.length === 0,
    error: failDetail ? `${failDetail}${suffix}` : '',
  };
}
