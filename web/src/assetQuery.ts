// 面板页 / SOCKS 页的筛选(纯前端:列表本来就整个取回来)。两页的「状态」「到期」「在用」一个口径。

import { dueLevel } from './format';
import type { Panel, Socks } from './types';

/** 状态:ok = 连得上 / 测通了;down = 连不上 / 测不通;untested = 还没检查 / 没测过 */
export type HealthFilter = '' | 'ok' | 'down' | 'untested';
export const HEALTH_FILTERS: Exclude<HealthFilter, ''>[] = ['ok', 'down', 'untested'];

/** 到期:soon = 7 天内到期(还没到期);overdue = 已过期;unset = 没填到期日 */
export type DueFilter = '' | 'soon' | 'overdue' | 'unset';
export const DUE_FILTERS: Exclude<DueFilter, ''>[] = ['soon', 'overdue', 'unset'];
export function matchDue(expireAt: number, f: DueFilter, now = Date.now()): boolean {
  if (!f) return true;
  if (f === 'unset') return !expireAt;
  return dueLevel(expireAt, now) === (f === 'soon' ? 'warn' : 'err');
}

/** 在用:used = 有客户的线路在用;unused = 没有 */
export type UseFilter = '' | 'used' | 'unused';
export const USE_FILTERS: Exclude<UseFilter, ''>[] = ['used', 'unused'];
const matchUse = (n: number, f: UseFilter) => !f || (f === 'used' ? n > 0 : n === 0);

export function panelHealth(p: Pick<Panel, 'checked_at' | 'check_error'>): Exclude<HealthFilter, ''> {
  return p.check_error ? 'down' : p.checked_at == null ? 'untested' : 'ok';
}
export function socksHealth(s: Pick<Socks, 'check'>): Exclude<HealthFilter, ''> {
  return !s.check ? 'untested' : s.check.ok ? 'ok' : 'down';
}
/** 面板上有没有客户:线路在这块面板上,或拿它当出口(旧版本的落地面板) */
export const panelUsers = (p: Pick<Panel, 'customer_count' | 'line_count' | 'exit_line_count'>) => p.customer_count || p.line_count + p.exit_line_count;
/** SOCKS 的地区:测出来的出口地区,没测过用按 IP 查到的国家 */
export const socksRegion = (s: Pick<Socks, 'check' | 'geo_country'>) => s.check?.loc || s.geo_country || '';

export interface PanelFilter {
  health: HealthFilter;
  due: DueFilter;
  use: UseFilter;
}
export const matchPanel = (p: Panel, f: PanelFilter, now = Date.now()) =>
  (!f.health || panelHealth(p) === f.health) && matchDue(p.expire_at, f.due, now) && matchUse(panelUsers(p), f.use);

export interface SocksQuery extends PanelFilter {
  /** 搜名称、地址、出口 IP、地区、备注、用到它的客户 */
  q: string;
  /** 地区代码(任一个);'' = 还不知道地区的 */
  regions: string[];
}
export const emptySocksQuery = (): SocksQuery => ({ q: '', health: '', due: '', use: '', regions: [] });

/** region:地区代码 → 显示的名字(搜索也按名字搜) */
export function matchSocks(s: Socks, f: SocksQuery, region: (code: string) => string, now = Date.now()): boolean {
  if (f.health && socksHealth(s) !== f.health) return false;
  if (!matchDue(s.expire_at, f.due, now) || !matchUse(s.seen_by, f.use)) return false;
  if (f.regions.length && !f.regions.includes(socksRegion(s))) return false;
  const q = f.q.trim().toLowerCase();
  if (!q) return true;
  const code = socksRegion(s);
  return [s.name, s.host, `${s.host}:${s.port}`, s.check?.ip, s.remark, code, code && region(code), ...s.users.map((u) => u.name)].some((x) => x?.toLowerCase().includes(q));
}
