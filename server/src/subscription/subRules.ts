// 客户的分流规则:给某位客户的订阅单独加几条「这些网站 → 走哪」和自建分组,客户更新订阅就生效,不用自己在客户端里配。
// - 条件:域名(连同子域名)、full:完整域名、keyword:关键词、IP / 网段;
// - 去向:他的某条线路、自建分组、代理(模板的主分组)、直连、拦截;
// - 分组:名字 + 类型(手动选 / 自动测速 / 故障转移)+ 他的几条线路;可以设成「专用」:组里的线路不再放进模板的分组
//   (节点选择、自动选择、各地区分组),只在这个分组里用。
// 只进 Clash 和 sing-box 的订阅,排在模板规则前面。线路这次没出节点(停了、删了、面板取不到)时,指向它的规则这次不出,
// 流量照模板原来的规则走。
// 不收 geosite: 这类分类写法:分类库是客户端自带的,各家新旧不一,配置里出现库里没有的分类整份订阅都加载不了。

import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import YAML from 'yaml';
import { InputError } from '../panels/repo';
import { parseNode, type ProxyNode } from './nodes';

export type SubGroupType = 'select' | 'url-test' | 'fallback';

export interface SubGroup {
  name: string;
  type: SubGroupType;
  /** 线路 id(这位客户的) */
  lines: number[];
  /** 专用:组里的线路只在自建分组里用,不放进模板的分组(节点选择、自动选择等)。不设就是 false */
  exclusive?: boolean;
}

export type SubTarget = { kind: 'line'; line_id: number } | { kind: 'group'; name: string } | { kind: 'proxy' } | { kind: 'direct' } | { kind: 'reject' };

export interface SubRule {
  /** 域名、full:完整域名、keyword:关键词、IP / 网段 */
  match: string[];
  to: SubTarget;
}

export interface SubRules {
  groups: SubGroup[];
  rules: SubRule[];
}

export const MAX_GROUPS = 10;
export const MAX_RULES = 30;
export const MAX_MATCH = 500;
const MAX_GROUP_NAME = 30;

const GROUP_TYPES = new Set<SubGroupType>(['select', 'url-test', 'fallback']);

/** 客户端自己占着的名字,分组不能叫这些 */
const RESERVED = new Set(['direct', 'reject', 'reject-drop', 'pass', 'compatible', 'global', 'proxy', '节点选择', '自动选择']);

export const emptySubRules = (): SubRules => ({ groups: [], rules: [] });

export const hasSubRules = (r: SubRules | null | undefined): boolean => !!r && (r.groups.length > 0 || r.rules.length > 0);

/** 库里存的 → 对象;空、坏的都当没配 */
export function parseSubRules(stored: unknown): SubRules {
  if (typeof stored !== 'string' || !stored) return emptySubRules();
  try {
    const v = JSON.parse(stored);
    return { groups: Array.isArray(v?.groups) ? v.groups : [], rules: Array.isArray(v?.rules) ? v.rules : [] };
  } catch {
    return emptySubRules();
  }
}

/** 存库:没配就是空串 */
export const storeSubRules = (r: SubRules): string => (hasSubRules(r) ? JSON.stringify(r) : '');

/** 配置里提到的线路 id */
export function linesInSubRules(r: SubRules): Set<number> {
  const ids = new Set<number>();
  for (const g of r.groups) for (const id of g.lines) ids.add(id);
  for (const rule of r.rules) if (rule.to.kind === 'line') ids.add(rule.to.line_id);
  return ids;
}

const LABEL = '[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?';
const DOMAIN = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})*$`);

function validDomain(raw: string, shown: string): string {
  // 中文域名转成 xn-- 的写法,客户端按这个匹配
  const host = /[^\x00-\x7f]/.test(raw) ? domainToASCII(raw) : raw;
  if (!host || !DOMAIN.test(host)) throw new InputError(`「${shown}」不是域名:写成 openai.com 这样,不带 https:// 和路径`);
  return host;
}

/**
 * 一项条件 → 规范写法:
 * - 域名(连同子域名):openai.com;贴进来的网址、*.openai.com、.openai.com、domain:openai.com 都折成它
 * - 完整域名:full:chat.openai.com
 * - 关键词:keyword:openai
 * - IP / 网段:1.2.3.4、203.0.113.0/24、2001:db8::/32
 */
export function normalizeMatch(raw: unknown): string {
  const shown = String(raw ?? '').trim();
  let s = shown.toLowerCase();
  if (!s) throw new InputError('条件里有空的一项');
  if (shown.length > 260 || /[\s,]/.test(s)) throw new InputError(`「${shown.slice(0, 40)}」里不能有空格和逗号,一行写一项`);
  if (/^(geosite|geoip|ext|ext-domain|ext-site|ext-ip|regexp):/.test(s)) {
    throw new InputError(`「${shown}」:这里不能写分类和正则,直接写域名(可以从「常用网站」里选)`);
  }
  if (s.startsWith('keyword:')) {
    const k = s.slice(8);
    if (!/^[a-z0-9._-]{1,60}$/.test(k)) throw new InputError(`「${shown}」:关键词只能是字母、数字、点和横线`);
    return `keyword:${k}`;
  }
  if (s.startsWith('full:')) return `full:${validDomain(s.slice(5), shown)}`;
  // IP / 网段
  const slash = s.lastIndexOf('/');
  const addr = (slash < 0 ? s : s.slice(0, slash)).replace(/^\[|\]$/g, '');
  const family = isIP(addr);
  if (family) {
    if (slash < 0) return addr;
    const bits = s.slice(slash + 1);
    if (!/^\d{1,3}$/.test(bits) || Number(bits) > (family === 4 ? 32 : 128)) throw new InputError(`「${shown}」的网段长度不对`);
    return `${addr}/${Number(bits)}`;
  }
  // 贴进来的网址只取域名
  if (s.includes('://')) {
    try {
      s = new URL(s).hostname;
    } catch {
      throw new InputError(`「${shown}」不是域名`);
    }
  } else {
    s = s.replace(/^domain:/, '').replace(/[/?#].*$/, '');
  }
  s = s.replace(/^(\*\.|\+\.|\.)/, '').replace(/\.$/, '');
  return validDomain(s, shown);
}

function validGroupName(raw: unknown): string {
  const name = String(raw ?? '').trim();
  if (!name) throw new InputError('分组要有名字');
  if (name.length > MAX_GROUP_NAME) throw new InputError(`分组名不能超过 ${MAX_GROUP_NAME} 个字符`);
  if (/[\u0000-\u001f\u007f,]/.test(name)) throw new InputError(`分组名「${name}」里不能有逗号和换行`);
  if (RESERVED.has(name.toLowerCase())) throw new InputError(`分组名不能叫「${name}」,这是客户端自己用的名字`);
  return name;
}

const lineId = (raw: unknown, lineIds: ReadonlySet<number>, where: string): number => {
  const id = Number(raw);
  if (!Number.isInteger(id) || !lineIds.has(id)) throw new InputError(`${where}选的线路不是这位客户的`);
  return id;
};

/**
 * 校验整份配置(整组替换)。lineIds = 能选的线路:这位客户现有的,加上原来配置里已经提到的
 * (线路删掉后原来的规则留着、这次订阅不出,不逼着先改规则才能存别的)
 */
export function validSubRules(raw: unknown, lineIds: ReadonlySet<number>): SubRules {
  if (raw === null || raw === undefined || raw === '') return emptySubRules();
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('sub_rules 要是 { groups, rules }');
  const input = raw as { groups?: unknown; rules?: unknown };
  const rawGroups = input.groups ?? [];
  const rawRules = input.rules ?? [];
  if (!Array.isArray(rawGroups) || !Array.isArray(rawRules)) throw new InputError('sub_rules 的 groups 和 rules 要是数组');
  if (rawGroups.length > MAX_GROUPS) throw new InputError(`每位客户最多 ${MAX_GROUPS} 个分组`);
  if (rawRules.length > MAX_RULES) throw new InputError(`每位客户最多 ${MAX_RULES} 条分流规则`);

  const names = new Set<string>();
  const groups = rawGroups.map((g: any): SubGroup => {
    const name = validGroupName(g?.name);
    if (names.has(name)) throw new InputError(`分组名「${name}」重复了`);
    names.add(name);
    const type = String(g?.type ?? 'select') as SubGroupType;
    if (!GROUP_TYPES.has(type)) throw new InputError(`分组「${name}」的类型只能是 select(手动选)、url-test(自动测速)、fallback(故障转移)`);
    if (!Array.isArray(g?.lines) || !g.lines.length) throw new InputError(`分组「${name}」至少要选一条线路`);
    if (g.exclusive != null && typeof g.exclusive !== 'boolean') throw new InputError(`分组「${name}」的 exclusive 只能是 true 或 false`);
    return { name, type, lines: [...new Set<number>(g.lines.map((x: unknown) => lineId(x, lineIds, `分组「${name}」`)))], ...(g.exclusive ? { exclusive: true } : {}) };
  });

  const rules = rawRules.map((r: any, i): SubRule => {
    const at = `第 ${i + 1} 条规则`;
    const list = (Array.isArray(r?.match) ? r.match : String(r?.match ?? '').split(/[\n,]/)).map((x: unknown) => String(x ?? '').trim()).filter(Boolean);
    if (!list.length) throw new InputError(`${at}没填条件`);
    let match: string[];
    try {
      match = [...new Set<string>(list.map(normalizeMatch))];
    } catch (e) {
      throw e instanceof InputError ? new InputError(`${at}:${e.message}`) : e;
    }
    if (match.length > MAX_MATCH) throw new InputError(`${at}的条件最多 ${MAX_MATCH} 项,多的拆成两条`);
    const kind = r?.to?.kind;
    let to: SubTarget;
    if (kind === 'proxy' || kind === 'direct' || kind === 'reject') to = { kind };
    else if (kind === 'line') to = { kind, line_id: lineId(r.to.line_id, lineIds, at) };
    else if (kind === 'group') {
      const name = String(r.to.name ?? '').trim();
      if (!names.has(name)) throw new InputError(`${at}指向的分组「${name}」不存在`);
      to = { kind, name };
    } else throw new InputError(`${at}的去向只能是线路、分组、代理、直连或拦截`);
    return { match, to };
  });
  return { groups, rules };
}

// ───── 套进订阅 ─────

/** 一个节点靠什么认:地址 + 端口 + 凭据。subconverter 会给节点名加国旗、重名的改名,名字对不上,这三样不变 */
export const nodeKey = (server: unknown, port: unknown, secret: unknown): string => `${String(server ?? '').replace(/^\[|\]$/g, '').toLowerCase()}|${Number(port) || 0}|${String(secret ?? '')}`;

export const keyOfNode = (n: ProxyNode): string => nodeKey(n.server, n.port, 'uuid' in n ? n.uuid : n.password);

export const DIRECT = 'DIRECT';
export const REJECT = 'REJECT';

export interface ResolvedGroup {
  name: string;
  type: SubGroupType;
  members: string[];
}

export interface ResolvedRule {
  suffix: string[];
  full: string[];
  keyword: string[];
  ip: string[];
  /** 节点名 / 分组名,或 DIRECT、REJECT */
  to: string;
}

export interface ResolvedSubRules {
  groups: ResolvedGroup[];
  rules: ResolvedRule[];
  /** 专用分组里的节点名:不放进模板的分组。没有就不带 */
  hidden?: string[];
}

/**
 * 把配置里的线路换成这份订阅里的节点名:
 * - nodesOfLine:线路 → 它在这份订阅里的节点名(没出节点就是空);
 * - proxy:「代理」指的那个分组(模板的主分组),没有就传空串;
 * - taken:订阅里已经有的节点名和分组名,自建分组撞名时在后面加 2、3…
 * 指向的线路 / 分组这次不在的规则丢掉。一条线路出了几个节点(面板配了多个地址)时,规则走第一个;放进分组的是全部
 */
export function resolveSubRules(cfg: SubRules, ctx: { nodesOfLine: (lineId: number) => string[]; proxy: string; taken: Iterable<string> }): ResolvedSubRules {
  const taken = new Set(ctx.taken);
  const finalName = new Map<string, string>();
  const groups: ResolvedGroup[] = [];
  const hidden = new Set<string>();
  for (const g of cfg.groups) {
    const members = [...new Set(g.lines.flatMap((id) => ctx.nodesOfLine(id)))];
    if (!members.length) continue;
    if (g.exclusive) for (const m of members) hidden.add(m);
    let name = g.name;
    for (let i = 2; taken.has(name); i++) name = `${g.name} ${i}`;
    taken.add(name);
    finalName.set(g.name, name);
    groups.push({ name, type: g.type, members });
  }
  const rules: ResolvedRule[] = [];
  for (const r of cfg.rules) {
    const to =
      r.to.kind === 'direct' ? DIRECT
      : r.to.kind === 'reject' ? REJECT
      : r.to.kind === 'proxy' ? ctx.proxy
      : r.to.kind === 'group' ? finalName.get(r.to.name)
      : ctx.nodesOfLine(r.to.line_id)[0];
    if (!to) continue;
    const out: ResolvedRule = { suffix: [], full: [], keyword: [], ip: [], to };
    for (const m of r.match) {
      if (m.startsWith('keyword:')) out.keyword.push(m.slice(8));
      else if (m.startsWith('full:')) out.full.push(m.slice(5));
      else if (isIP(m.split('/')[0])) out.ip.push(m.includes('/') ? m : `${m}/${isIP(m) === 4 ? 32 : 128}`);
      else out.suffix.push(m);
    }
    rules.push(out);
  }
  return { groups, rules, ...(hidden.size ? { hidden: [...hidden] } : {}) };
}

/**
 * 专用分组的节点从别的分组里拿掉后,各分组还剩哪些成员。
 * - 订阅里的节点全是专用的(拿掉就没有普通节点了):不拿,返回 null,订阅和没设专用时一样;
 * - 某个分组拿完空了(比如只匹配到这几个节点的地区分组):放一个 DIRECT,和 subconverter 对空分组的做法一样。
 */
export function withoutHidden(members: string[][], hidden: readonly string[] | undefined, allNodes: readonly string[]): string[][] | null {
  if (!hidden?.length) return null;
  const drop = new Set(hidden);
  if (!allNodes.some((n) => !drop.has(n))) return null;
  return members.map((list) => {
    const left = list.filter((m) => !drop.has(m));
    return left.length ? left : [DIRECT];
  });
}

/** 顶层的 `键:` 一行在哪(没有返回 -1) */
const sectionAt = (text: string, key: string): number => text.search(new RegExp(`^${key}:[ \\t]*$`, 'm'));

/** 这一段里列表项的缩进(subconverter 是两个空格) */
function itemIndent(section: string): string {
  return section.match(/^([ \t]*)- /m)?.[1] ?? '  ';
}

const q = (s: string) => JSON.stringify(s);

function clashGroup(g: ResolvedGroup, indent: string): string {
  const pad = `${indent}  `;
  const test = g.type === 'select' ? [] : [`${pad}url: http://www.gstatic.com/generate_204`, `${pad}interval: 300`, ...(g.type === 'url-test' ? [`${pad}tolerance: 50`] : [])];
  return [`${indent}- name: ${q(g.name)}`, `${pad}type: ${g.type}`, ...test, `${pad}proxies:`, ...g.members.map((m) => `${pad}  - ${q(m)}`)].join('\n');
}

function clashRuleLines(r: ResolvedRule, indent: string): string[] {
  // Clash 的规则按逗号分段,去向的名字里带逗号就写不出来(节点名一般不会带)
  if (r.to.includes(',')) return [];
  const line = (text: string) => `${indent}- ${q(text)}`;
  return [
    ...r.full.map((d) => line(`DOMAIN,${d},${r.to}`)),
    ...r.suffix.map((d) => line(`DOMAIN-SUFFIX,${d},${r.to}`)),
    ...r.keyword.map((k) => line(`DOMAIN-KEYWORD,${k},${r.to}`)),
    ...r.ip.map((c) => line(`${c.includes(':') ? 'IP-CIDR6' : 'IP-CIDR'},${c},${r.to},no-resolve`)),
  ];
}

/**
 * 给 subconverter 生成的 Clash 配置套上分流规则:自建分组接在 proxy-groups 最后,规则插在 rules 最前(先于模板的规则)。
 * 只在原文里插行,节点、模板的分组和规则一字不动。keysOfLine:线路 id → 它各个节点的 nodeKey。
 * 有专用分组时例外:模板的分组要拿掉那几个节点,proxy-groups 这一段按解析出来的重写一遍(内容不变,只是少了那几个成员)。
 * 配置的样子认不出来(没有这三段、顺序不对、解析不了)就原样返回,订阅照常能用
 */
export function applyClashSubRules(yamlText: string, cfg: SubRules, keysOfLine: ReadonlyMap<number, string[]>): string {
  if (!hasSubRules(cfg)) return yamlText;
  const pAt = sectionAt(yamlText, 'proxies');
  const gAt = sectionAt(yamlText, 'proxy-groups');
  const rAt = sectionAt(yamlText, 'rules');
  if (pAt < 0 || gAt < pAt || rAt < gAt) return yamlText;
  let proxies: any[];
  let groups: any[];
  try {
    proxies = YAML.parse(yamlText.slice(pAt, gAt))?.proxies ?? [];
    groups = YAML.parse(yamlText.slice(gAt, rAt))?.['proxy-groups'] ?? [];
  } catch {
    return yamlText;
  }
  if (!Array.isArray(proxies) || !Array.isArray(groups)) return yamlText;
  const nameByKey = new Map<string, string>();
  for (const p of proxies) if (p && typeof p.name === 'string') nameByKey.set(nodeKey(p.server, p.port, p.uuid ?? p.password), p.name);
  const groupNames = groups.map((g) => g?.name).filter((n): n is string => typeof n === 'string');
  const resolved = resolveSubRules(cfg, {
    nodesOfLine: (id) => (keysOfLine.get(id) ?? []).flatMap((k) => nameByKey.get(k) ?? []),
    proxy: groupNames[0] ?? '',
    taken: [...nameByKey.values(), ...groupNames, DIRECT, REJECT],
  });
  const groupText = resolved.groups.map((g) => clashGroup(g, itemIndent(yamlText.slice(gAt, rAt)))).join('\n');
  const ruleText = resolved.rules.flatMap((r) => clashRuleLines(r, itemIndent(yamlText.slice(rAt)))).join('\n');
  if (!groupText && !ruleText) return yamlText;
  const rulesLineEnd = yamlText.indexOf('\n', rAt);
  // 专用分组:模板分组里的成员都是 proxies 数组(subconverter 已经把筛选展开了),认不出的分组不动
  const listed = groups.map((g) => (Array.isArray(g?.proxies) ? g.proxies.map(String) : []));
  const kept = withoutHidden(listed, resolved.hidden, [...nameByKey.values()]);
  const templateGroups = kept ? YAML.stringify({ 'proxy-groups': groups.map((g, i) => (Array.isArray(g?.proxies) ? { ...g, proxies: kept[i] } : g)) }, { lineWidth: 0 }) : null;
  const head = templateGroups ? yamlText.slice(0, gAt) + templateGroups : yamlText.slice(0, rAt);
  const rulesLine = rulesLineEnd < 0 ? yamlText.slice(rAt) : yamlText.slice(rAt, rulesLineEnd);
  const rest = rulesLineEnd < 0 ? '' : yamlText.slice(rulesLineEnd + 1);
  return [head.replace(/\n*$/, ''), ...(groupText ? [groupText] : []), rulesLine, ...(ruleText ? [ruleText] : []), rest].join('\n');
}

/** 一个链接的 nodeKey。本系统解析不了的写法(只有 subconverter 认的传输方式等)按网址的样子取地址、端口、用户名 */
export function linkKey(link: string): string | null {
  const node = parseNode(link);
  if (node) return keyOfNode(node);
  try {
    const url = new URL(link);
    return url.hostname && url.username ? nodeKey(url.hostname, url.port, decodeURIComponent(url.username)) : null;
  } catch {
    return null;
  }
}

/** 各线路的节点 key(线路 id → 它出的每个链接的 key) */
export function lineNodeKeys(lines: { line_id: number; links: string[] }[]): Map<number, string[]> {
  return new Map(lines.map((l) => [l.line_id, l.links.flatMap((x) => linkKey(x) ?? [])]));
}

/** sing-box:按解析出来的节点(名字就是出站的 tag)解开配置 */
export function resolveForSingbox(cfg: SubRules, nodes: ProxyNode[], keysOfLine: ReadonlyMap<number, string[]>, names: { proxy: string; taken: string[] }): ResolvedSubRules {
  const nameByKey = new Map(nodes.map((n) => [keyOfNode(n), n.name]));
  return resolveSubRules(cfg, {
    nodesOfLine: (id) => (keysOfLine.get(id) ?? []).flatMap((k) => nameByKey.get(k) ?? []),
    proxy: names.proxy,
    taken: [...nodes.map((n) => n.name), ...names.taken],
  });
}
