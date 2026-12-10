// 客户页的搜索 / 过滤 / 排序(纯前端:客户列表本来就整个取回来)。

import { dueLevel } from './format';
import type { Customer, Line, Panel, RouteHop, Socks } from './types';

export type CustomerSort = 'name' | 'expire' | 'used' | 'fee' | 'created' | 'fetched' | 'online';
/** '' = 全部;soon = 7 天内到期(还没到期);lines_off = 客户正常,但有线路停着(面板上被停了、或面板上已经没这个客户端) */
export type CustomerStateFilter = '' | 'active' | 'soon' | 'over_quota' | 'expired' | 'paused' | 'lines_off';
export const CUSTOMER_SORTS: CustomerSort[] = ['name', 'expire', 'used', 'fee', 'created', 'fetched', 'online'];
export const CUSTOMER_STATES: Exclude<CustomerStateFilter, ''>[] = ['active', 'soon', 'over_quota', 'expired', 'paused', 'lines_off'];

/** 数量筛选:'' = 不限;'0'…'4' = 正好这么多;'5+' = 5 个及以上 */
export type CountFilter = '' | '0' | '1' | '2' | '3' | '4' | '5+';
export const COUNT_FILTERS: Exclude<CountFilter, ''>[] = ['0', '1', '2', '3', '4', '5+'];
export const matchCount = (n: number, f: CountFilter) => !f || (f === '5+' ? n >= 5 : n === Number(f));

/** 规则分流:'' = 不限;any = 有线路按规则分了出口;hub = 有在 xui-hub 里配的出口规则;panel = 有面板上手配的分流规则;none = 都没有 */
export type SplitFilter = '' | 'any' | 'hub' | 'panel' | 'none';
export const SPLIT_FILTERS: Exclude<SplitFilter, ''>[] = ['any', 'hub', 'panel', 'none'];
/** 线路在 xui-hub 里配了出口规则 */
const splitByHub = (l: Line) => (l.rules?.length ?? 0) > 0;
/** 面板上读到点名这条线路、带条件的规则,又不是 xui-hub 写的(3x-ui 里手配的,只点名他或点名了好几个人) */
const splitByPanel = (l: Line) => !!l.routes?.some((h) => !h.fallback && h.origin !== 'xui');
export function matchSplit(c: Customer, f: SplitFilter): boolean {
  if (!f) return true;
  const hub = c.lines.some(splitByHub);
  const panel = c.lines.some(splitByPanel);
  return f === 'hub' ? hub : f === 'panel' ? panel : f === 'none' ? !hub && !panel : hub || panel;
}

export interface CustomerQuery {
  /** 搜名字、备注、线路 email、节点名 */
  q: string;
  /** 有线路在这些面板上(任一块;中转线路的入口和出口面板都算) */
  panels: number[];
  state: CustomerStateFilter;
  /** 有线路在带这些标签的面板上(任一个标签;中转线路的入口和出口面板都算) */
  tags: string[];
  /** 线路条数 */
  lines: CountFilter;
  /** 落地 IP 个数(主出口和分流出去的都算,见 exitIps) */
  exits: CountFilter;
  /** 有线路落地在这些 IP 上(任一个;主出口和分流出去的都算,见 lineExitIps) */
  ips: string[];
  /** 规则分流 */
  split: SplitFilter;
  sort: CustomerSort;
  /** 反过来排 */
  reverse: boolean;
}

/** 客户最近一次在线:各条线路在面板上记的最近在线时间取最新的;0 = 没记到过(面板没给、或从没连过) */
export const lastOnline = (c: Customer) => c.lines.reduce((m, l) => Math.max(m, l.last_online || 0), 0);

/** 各排序默认的方向:名字 A→Z、到期日近的在前;流量 / 月费 / 新建 / 拉订阅 / 在线都是大的(新的)在前 */
const DESC: Record<CustomerSort, boolean> = { name: false, expire: false, used: true, fee: true, created: true, fetched: true, online: true };
/** 排序用的值;null = 没有(不限期、没填月费、没拉过订阅、没在线过),不管正着反着都排最后 */
const KEY: Record<CustomerSort, (c: Customer) => number | string | null> = {
  name: (c) => c.name,
  expire: (c) => c.expire_at || null,
  used: (c) => c.used,
  fee: (c) => c.monthly_fee,
  created: (c) => c.created_at,
  fetched: (c) => c.sub_fetched_at || null,
  online: (c) => lastOnline(c) || null,
};

/** 名字按中文排(汉字按拼音,字母不分大小写,数字按大小),不随浏览器语言变 */
const collator = new Intl.Collator('zh', { numeric: true, sensitivity: 'base' });
const byName = (a: Customer, b: Customer) => collator.compare(a.name, b.name) || a.id - b.id;

export const usesPanel = (c: Customer, ids: Set<number>) => c.lines.some((l) => ids.has(l.panel_id) || (l.exit_panel_id != null && ids.has(l.exit_panel_id)));

export function matchState(c: Customer, state: CustomerStateFilter, now = Date.now()): boolean {
  if (state === 'soon') return c.state !== 'expired' && dueLevel(c.expire_at, now) === 'warn';
  // 超额 / 到期 / 暂停的客户线路本来就是被停的,不算在这里
  if (state === 'lines_off') return c.state === 'active' && c.lines.some((l) => !l.enable);
  return !state || c.state === state;
}

/** 面板的 IP:检查时解析出来的,还没解析就用地址里的主机名 */
export function panelIp(p: Pick<Panel, 'ip' | 'base_url'>): string {
  if (p.ip) return p.ip;
  try {
    return new URL(p.base_url).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return '';
  }
}
/** SOCKS 的出口 IP:测过就用测到的,没测过用它的地址 */
export const socksIp = (s: Pick<Socks, 'host' | 'check'>) => s.check?.ip || s.host;
const hostOf = (address: string) => address.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');

/**
 * 一条线路主出口落地的 IP(没被出口规则接住的流量从哪个 IP 出去);拦截 / 认不出返回 ''。
 * 中转到另一块面板 → 那块面板的 IP;出口是 SOCKS → SOCKS 的出口 IP;直出 → 所在面板的 IP。
 * 面板上实际的出口读到了就按实际的算,带条件的规则(如流媒体单走)不算。
 */
export function lineExitIp(l: Line, panels: Map<number, Panel>, socks: Map<number, Socks>): string {
  const { ipOfPanel, ipOfSocks, ipOfHop } = ipLookups(l, panels, socks);
  if (l.kind === 'relay' && l.exit_kind === 'panel') return ipOfPanel(l.exit_panel_id);
  const hop = l.routes?.find((h) => h.fallback);
  if (hop) return ipOfHop(hop.to);
  if (l.kind === 'relay' && l.exit_kind === 'socks') return ipOfSocks(l.exit_socks_id);
  return l.kind === 'direct' ? ipOfPanel(l.panel_id) : '';
}

function ipLookups(l: Line, panels: Map<number, Panel>, socks: Map<number, Socks>) {
  const ipOfPanel = (id: number | null | undefined) => {
    const p = id != null ? panels.get(id) : undefined;
    return p ? panelIp(p) : '';
  };
  const ipOfSocks = (id: number | null | undefined) => {
    const s = id != null ? socks.get(id) : undefined;
    return s ? socksIp(s) : '';
  };
  /** 面板路由规则里一个出口落地的 IP:规则写在线路所在(入口)面板上,直出就是这块面板 */
  const ipOfHop = (to: RouteHop['to']) => {
    if (to.socks_id != null) return ipOfSocks(to.socks_id) || (to.address ? hostOf(to.address) : '');
    if (to.kind === 'direct') return ipOfPanel(l.panel_id);
    if (to.address) {
      // 连到了另一块登记过的面板(按地址认),落地就是那块面板
      const host = hostOf(to.address);
      for (const p of panels.values()) if (p.ip === host || panelIp(p) === host) return panelIp(p);
      return host;
    }
    return '';
  };
  return { ipOfPanel, ipOfSocks, ipOfHop };
}

/**
 * 一条线路所有落地的 IP(去重):主出口,加上按规则分流出去的。
 * 读到了面板的路由规则就按面板上实际的(含 3x-ui 里手配的);还没读到就按 xui-hub 里配的出口规则。拦截的不算。
 */
export function lineExitIps(l: Line, panels: Map<number, Panel>, socks: Map<number, Socks>): string[] {
  const { ipOfPanel, ipOfSocks, ipOfHop } = ipLookups(l, panels, socks);
  const out = [lineExitIp(l, panels, socks)];
  if (l.routes) for (const h of l.routes) if (!h.fallback) out.push(ipOfHop(h.to));
  if (!l.routes) for (const r of l.rules ?? []) out.push(r.to.kind === 'socks' ? ipOfSocks(r.to.socks_id) : r.to.kind === 'direct' ? ipOfPanel(l.panel_id) : '');
  return [...new Set(out.filter(Boolean))];
}

/** 客户所有线路的落地 IP(去重;主出口和分流出去的都算) */
export function exitIps(c: Customer, panels: Map<number, Panel>, socks: Map<number, Socks>): string[] {
  return [...new Set(c.lines.flatMap((l) => lineExitIps(l, panels, socks)))];
}

/** 落地 IP 是谁的:面板的 IP → 面板名,SOCKS 的出口 IP → SOCKS 名(同一个 IP 可能有好几个) */
export function exitIpOwners(panels: Iterable<Panel>, socks: Iterable<Socks>): Map<string, string[]> {
  const owners = new Map<string, string[]>();
  const add = (ip: string, name: string) => {
    if (!ip) return;
    const list = owners.get(ip) ?? [];
    if (!list.includes(name)) list.push(name);
    owners.set(ip, list);
  };
  for (const p of panels) add(panelIp(p), p.name);
  for (const s of socks) add(socksIp(s), s.name);
  return owners;
}

/** 带这些标签(任一个)的面板 id */
export function panelsTagged(panels: Iterable<Panel>, tags: string[]): Set<number> {
  const want = new Set(tags);
  return new Set([...panels].filter((p) => p.tags?.some((t) => want.has(t))).map((p) => p.id));
}

/** 按标签 / 落地 IP 筛选要用的面板、SOCKS 列表 */
export interface QueryContext {
  panels: Panel[];
  socks: Socks[];
}

export function queryCustomers(list: Customer[], f: CustomerQuery, now = Date.now(), ctx: QueryContext = { panels: [], socks: [] }): Customer[] {
  const q = f.q.trim().toLowerCase();
  const panels = new Set(f.panels);
  const tagged = f.tags.length ? panelsTagged(ctx.panels, f.tags) : null;
  const pm = new Map(ctx.panels.map((p) => [p.id, p]));
  const sm = new Map(ctx.socks.map((s) => [s.id, s]));
  const ips = new Set(f.ips);
  const shown = list.filter(
    (c) =>
      (!q || [c.name, c.remark, ...c.lines.flatMap((l) => [l.email, l.node_name])].some((s) => s?.toLowerCase().includes(q))) &&
      (!panels.size || usesPanel(c, panels)) &&
      (!tagged || usesPanel(c, tagged)) &&
      matchState(c, f.state, now) &&
      matchCount(c.lines.length, f.lines) &&
      (!f.exits || matchCount(exitIps(c, pm, sm).length, f.exits)) &&
      (!ips.size || exitIps(c, pm, sm).some((ip) => ips.has(ip))) &&
      matchSplit(c, f.split),
  );
  const key = KEY[f.sort];
  const flip = DESC[f.sort] !== f.reverse;
  return shown.sort((a, b) => {
    const x = key(a);
    const y = key(b);
    if (x == null || y == null) return x == null && y == null ? byName(a, b) : x == null ? 1 : -1;
    const d = typeof x === 'string' ? collator.compare(x, String(y)) : x - (y as number);
    return (flip ? -d : d) || byName(a, b);
  });
}
