// 客户的访问记录:面板的 Xray 开了访问日志时,每次同步顺带读新增的日志,记下客户访问了哪些网站。
// 只有域名(有的客户端自己先解析,就只有 IP),没有具体网页。同一小时里同一个网站合成一行,保留 VISIT_KEEP_DAYS 天。
// 只记客户线路的;备份里不带这些记录(见 backup.ts),API 令牌也读不了(见 http/tokens.ts)。

import { editXrayChecked, type RouteAdmin } from '../lines/relay';
import type { DB } from '../db';

export const VISIT_KEEP_DAYS = 7;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** 平常一轮读多少条;读到的全是新的(这一轮特别多)再按面板的上限读一次 */
const READ_COUNT = 1000;
const READ_MAX = 10_000;

/** 面板 /server/xraylogs 的一条(只列用得到的字段) */
export interface AccessEntry {
  DateTime?: string;
  ToAddress?: string;
  Email?: string;
}

/** 面板的 Xray 现在记不记访问日志(空、none 都是不记到文件) */
export const accessLogOn = (xray: any): boolean => {
  const path = xray?.log?.access;
  return typeof path === 'string' && path !== '' && path !== 'none';
};

/** 在面板上开 / 关访问日志:改 Xray 配置里的 log.access 并重启 Xray,读回核对,没成就改回去。已经是这个状态的不动。返回读回来的状态 */
export async function switchAccessLog(admin: RouteAdmin, on: boolean): Promise<boolean> {
  const back = await editXrayChecked(
    admin,
    (xray) => {
      if (!Array.isArray(xray.outbounds) || !xray.outbounds.length) throw new Error('读到的 Xray 配置不完整(没有出站)');
      if (accessLogOn(xray) !== on) xray.log = { ...xray.log, access: on ? './access.log' : 'none' };
    },
    (back) => {
      if (accessLogOn(back) !== on) throw new Error('改完读回来,访问日志的开关不对');
    },
  );
  return accessLogOn(back);
}

/** 记下 3x-ui 现在的状态;on 只能是从面板读到的,以 3x-ui 为准 */
export function recordAccessLog(db: DB, panelId: number, on: boolean): void {
  db.prepare('UPDATE panels SET access_log = ? WHERE id = ?').run(on ? 1 : 0, panelId);
}

/** 日志时间 → 微秒(Date 只到毫秒,同一毫秒里的多条要分得开) */
export function microsOf(iso: string | undefined): number {
  const ms = Date.parse(iso ?? '');
  if (!(ms > 0)) return 0;
  const frac = /\.(\d+)/.exec(iso!)?.[1] ?? '';
  return Math.floor(ms / 1000) * 1_000_000 + Number(frac.padEnd(6, '0').slice(0, 6));
}

/** 「tcp:www.example.com:443」→ www.example.com;DNS 查询(53 端口)和认不出来的返回 null */
export function hostOf(to: string | undefined): string | null {
  const m = /^(?:(?:tcp|udp):)?(?:\[([0-9a-f:.]+)\]|([^:\s[\]]+)):(\d+)$/i.exec(to ?? '');
  if (!m || m[3] === '53') return null;
  const host = (m[1] ?? m[2]).toLowerCase().replace(/\.$/, '');
  return host && host.length <= 253 ? host : null;
}

/** 读这块面板新增的访问日志,记到客户头上 */
export async function syncVisits(db: DB, panelId: number, read: (count: number) => Promise<AccessEntry[]>, now = Date.now()): Promise<void> {
  const seen = (db.prepare('SELECT at FROM visit_cursors WHERE panel_id = ?').get(panelId) as { at: number } | undefined)?.at ?? 0;
  const load = async (count: number) => (await read(count)).map((e) => ({ at: microsOf(e.DateTime), host: hostOf(e.ToAddress), email: e.Email ?? '' })).filter((e) => e.at > 0);
  let entries = await load(READ_COUNT);
  if (entries.length >= READ_COUNT && entries.every((e) => e.at > seen)) entries = await load(READ_MAX);
  if (!entries.length) return;
  const newest = entries.reduce((m, e) => Math.max(m, e.at), 0);
  const owner = new Map((db.prepare('SELECT email, customer_id FROM lines WHERE panel_id = ?').all(panelId) as { email: string; customer_id: number }[]).map((r) => [r.email, r.customer_id]));
  const add = db.prepare(
    `INSERT INTO visits (customer_id, hour, host, panel_id, hits, last_at) VALUES (?, ?, ?, ?, 1, ?)
     ON CONFLICT (customer_id, hour, host, panel_id) DO UPDATE SET hits = hits + 1, last_at = MAX(last_at, excluded.last_at)`,
  );
  db.transaction(() => {
    for (const e of entries) {
      const customer = owner.get(e.email);
      // 面板的钟快了的,按现在算
      const at = Math.min(Math.floor(e.at / 1000), now);
      if (e.at <= seen || !e.host || customer === undefined || at < now - VISIT_KEEP_DAYS * DAY_MS) continue;
      add.run(customer, Math.floor(at / HOUR_MS), e.host, panelId, at);
    }
    // 面板的钟往回拨过时 newest 会比记下的小,跟着它走,不然要等追上才有新记录
    db.prepare('INSERT INTO visit_cursors (panel_id, at) VALUES (?, ?) ON CONFLICT (panel_id) DO UPDATE SET at = excluded.at').run(panelId, newest);
  })();
}

export function pruneVisits(db: DB, now = Date.now()): void {
  // 按客户删才用得上主键,不用每分钟扫全表
  db.prepare('DELETE FROM visits WHERE customer_id IN (SELECT id FROM customers) AND hour < ?').run(Math.floor((now - VISIT_KEEP_DAYS * DAY_MS) / HOUR_MS));
}

export interface VisitRow {
  host: string;
  /** 这一小时里连了几次 */
  hits: number;
  last_at: number;
  panel_id: number;
  /** 面板删了就是删之前的名字 */
  panel_name: string;
}

const PAGE = 200;
/** 一位客户的访问记录,新的在前;q 按网站名过滤 */
export function listVisits(db: DB, customerId: number, opts: { q?: string; offset?: number } = {}): { days: number; rows: VisitRow[]; more: boolean } {
  const rows = db
    .prepare(
      `SELECT v.host, v.hits, v.last_at, v.panel_id, COALESCE(p.name, rp.name, '') AS panel_name
       FROM visits v LEFT JOIN panels p ON p.id = v.panel_id LEFT JOIN removed_panels rp ON rp.id = v.panel_id
       WHERE v.customer_id = @id AND instr(v.host, @q) > 0 ORDER BY v.last_at DESC, v.host LIMIT @limit OFFSET @offset`,
    )
    .all({ id: customerId, q: (opts.q ?? '').trim().toLowerCase(), limit: PAGE + 1, offset: opts.offset ?? 0 }) as VisitRow[];
  return { days: VISIT_KEEP_DAYS, rows: rows.slice(0, PAGE), more: rows.length > PAGE };
}
