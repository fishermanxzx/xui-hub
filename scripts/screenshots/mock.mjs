// README 截图用的假接口:静态页来自 web/dist,/api 返回演示数据(全是 example 域名和文档保留 IP)。
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { extname, join } from 'node:path';

const DIST = process.argv[2];
const PORT = Number(process.argv[3] || 18800);
const now = Date.now();
const DAY = 86_400_000;
const GB = 1024 ** 3;

const panels = [
  { id: 1, name: '香港-1', base_url: 'https://hk1.example.com:2053/panel', ip: '203.0.113.10', node_name: '香港 01', tags: ['香港', '中转'], traffic_ratio: 1, inbound_count: 2, client_count: 5, panel_version: '3.11.0', xray_version: '26.10.31', monthly_cost: 45, expire_at: now + 52 * DAY, geo_lat: 22.3193, geo_lng: 114.1694, geo_city: 'Hong Kong', geo_country: 'HK', geo_manual: false, geo_error: '' },
  { id: 2, name: '美国-1', base_url: 'https://us1.example.com:2053/panel', ip: '198.51.100.8', node_name: '美国 01', tags: ['美国', '便宜'], traffic_ratio: 1, inbound_count: 3, client_count: 4, panel_version: '3.11.0', xray_version: '26.10.31', monthly_cost: 30, expire_at: now + 5 * DAY, geo_lat: 34.0522, geo_lng: -118.2437, geo_city: 'Los Angeles', geo_country: 'US', geo_manual: false, geo_error: '' },
  { id: 3, name: '日本-1', base_url: 'https://jp1.example.com:2053/panel', ip: '192.0.2.31', node_name: '', tags: ['日本'], traffic_ratio: 1, inbound_count: 2, client_count: 2, panel_version: '3.10.2', xray_version: '26.10.21', monthly_cost: null, expire_at: 0, geo_lat: 35.6895, geo_lng: 139.6917, geo_city: '东京', geo_country: '', geo_manual: true, geo_error: '' },
].map((p) => ({ ...p, created_at: now - 40 * DAY, checked_at: now - 20_000, check_ok_at: now - 20_000, check_error: null, xray_state: 'running', access_log: p.id !== 3 }));

const socks = [
  { id: 1, name: '美国家宽-ATT', host: 'isp-us.example.net', port: 10002, username: 'user01', has_password: true, remark: '月付', monthly_cost: 15, expire_at: now + 15 * DAY, geo_lat: 37.3394, geo_lng: -121.895, geo_city: 'San Jose', geo_country: 'US', geo_manual: false, geo_error: '', check: { at: now - 20_000, ok: true, ms: 182, ip: '203.0.113.45', loc: 'US', error: null, ok_at: now - 20_000, fail_count: 0, fail_since: null } },
  { id: 2, name: '台湾家宽', host: 'tw.example.net', port: 52755, username: 'tw88', has_password: true, remark: '', monthly_cost: 12.5, expire_at: now + 3 * DAY, geo_lat: 25.0478, geo_lng: 121.5319, geo_city: 'Taipei', geo_country: 'TW', geo_manual: false, geo_error: '', check: { at: now - 20_000, ok: true, ms: 96, ip: '198.51.100.23', loc: 'TW', error: null, ok_at: now - 20_000, fail_count: 0, fail_since: null } },
  { id: 3, name: '备用机房', host: '192.0.2.77', port: 1080, username: '', has_password: false, remark: '临时', monthly_cost: null, expire_at: now - 2 * DAY, geo_lat: 1.3521, geo_lng: 103.8198, geo_city: 'Singapore', geo_country: 'SG', geo_manual: false, geo_error: '', check: { at: now - 20_000, ok: false, ms: 10000, ip: '192.0.2.77', loc: 'SG', error: '连接代理失败:超时(10 秒)', ok_at: now - 3_600_000, fail_count: 60, fail_since: now - 3_590_000 } },
  { id: 4, name: '日本-1 自建', host: 'jp1.example.com', port: 31825, username: 'jp-relay', has_password: true, remark: '日本-1 上自己建的 mixed 入站', monthly_cost: null, expire_at: 0, geo_lat: 35.6895, geo_lng: 139.6917, geo_city: 'Tokyo', geo_country: 'JP', geo_manual: false, geo_error: '', check: { at: now - 20_000, ok: true, ms: 64, ip: '192.0.2.31', loc: 'JP', error: null, ok_at: now - 20_000, fail_count: 0, fail_since: null } },
].map((s) => ({ ...s, created_at: now - 30 * DAY, updated_at: now - DAY }));

let lid = 0;
const line = (customer_id, o) => ({
  id: ++lid, customer_id, exit_kind: null, exit_panel_id: null, exit_panel_name: null, exit_port: null, exit_socks_id: null, exit_socks_name: null, exit_label: '', node_name: '', panel_node_name: '', rules: [], routes: null, routes_at: 0,
  created_at: now - 12 * DAY, enable: true, auto_disabled: false, last_online: now - 180_000, synced_at: now - 20_000, ...o,
});
const customer = (id, name, remark, quotaGb, expireDays, lines, extra = {}) => {
  const used_up = lines.reduce((s, l) => s + l.up, 0);
  const used_down = lines.reduce((s, l) => s + l.down, 0);
  const used = used_up + used_down;
  const quota_bytes = quotaGb * GB;
  const expire_at = expireDays == null ? 0 : now + expireDays * DAY;
  const state = expire_at && expire_at <= now ? 'expired' : quota_bytes && used >= quota_bytes ? 'over_quota' : 'active';
  const token = ['8Fq2mXvT1kLr9aZc0WbnYeHd', 'pV7sQ3uJxN5tRg2Kc8LmZa1E', 'Hy6dTz4BwC9eXo3MfN1qKs7U'][id - 1];
  return { id, name, remark, quota_bytes, expire_at, sub_token: token, sub_url: `https://hub.example.com/sub/${token}`, sub_fetched_at: now - 2_400_000, sub_fetched_ua: 'clash-verge/v2.2.3', sub_clients: 2, sub_ips: 2, created_at: now - 30 * DAY, updated_at: now - DAY, lines, actual_up: used_up, actual_down: used_down, actual_used: used, carried_up: 0, carried_down: 0, carried_used_up: 0, carried_used_down: 0, used_up, used_down, used, state, sub_links: [], upstreams: [], upstream_mode: 'merge', upstream_userinfo: false, monthly_fee: null, paused_at: 0, sub_rules: { groups: [], rules: [] }, ...extra };
};
const customers = [
  customer(1, '张三', '月付 30', 200, 18, [
    line(1, { kind: 'direct', panel_id: 2, panel_name: '美国-1', inbound_id: 1, inbound_remark: 'vless-reality', protocol: 'vless', email: '张三', up: 2.1 * GB, down: 31.6 * GB }),
    line(1, { kind: 'relay', panel_id: 1, panel_name: '香港-1', inbound_id: 1, inbound_remark: 'vless-reality', protocol: 'vless', email: '张三', up: 1.3 * GB, down: 22.4 * GB, exit_kind: 'socks', exit_socks_id: 4, exit_socks_name: '日本-1 自建', exit_label: 'SOCKS 日本-1 自建', node_name: '日本 01',
      // 在 xui-hub 里配的出口规则:流媒体走美国家宽
      rules: [{ domain: ['geosite:netflix', 'geosite:disney'], ip: [], port: '', network: '', to: { kind: 'socks', socks_id: 1 } }],
      // 面板上按规则分了多个出口:流媒体走美国家宽(上面的规则),Google、OpenAI 走面板上手配的规则,Telegram 被多人共用的规则拦截,其余走日本
      routes_at: now - 50_000,
      routes: [
        { when: { domain: ['geosite:netflix', 'geosite:disney'] }, to: { kind: 'socks', tag: 'socks-us', address: 'isp-us.example.net:10002', socks_id: 1 }, fallback: false, origin: 'xui' },
        { when: { domain: ['geosite:google'] }, to: { kind: 'socks', tag: 'socks-us', address: 'isp-us.example.net:10002', socks_id: 1 }, fallback: false, origin: 'own' },
        { when: { domain: ['geosite:openai'] }, to: { kind: 'proxy', tag: 'sg-vless', address: 'sg.example.com:443' }, fallback: false, origin: 'own' },
        { when: { ip: ['geoip:telegram'] }, to: { kind: 'block', tag: 'blocked' }, fallback: false, origin: 'shared' },
        { when: {}, to: { kind: 'socks', tag: 'socks-jp', address: 'jp1.example.com:31825', socks_id: 4 }, fallback: true, origin: 'xui' },
      ] }),
    line(1, { kind: 'relay', panel_id: 1, panel_name: '香港-1', inbound_id: 2, inbound_remark: 'hy2', protocol: 'hysteria', email: '张三-2', up: 0.4 * GB, down: 5.6 * GB, exit_kind: 'socks', exit_socks_id: 1, exit_socks_name: '美国家宽-ATT', exit_label: 'SOCKS 美国家宽-ATT' }),
  ], {
    monthly_fee: 30, last_payment: { amount: 30, paid_at: now - 12 * DAY },
    // 分流规则:AI 走美国那条线路,公司内网直连
    sub_rules: {
      groups: [{ name: 'AI', type: 'select', lines: [1] }],
      rules: [
        { match: ['openai.com', 'chatgpt.com', 'anthropic.com', 'claude.ai'], to: { kind: 'group', name: 'AI' } },
        { match: ['intra.example.com', '10.0.0.0/8'], to: { kind: 'direct' } },
      ],
    },
  }),
  customer(2, '李四', '流量包', 100, 40, [
    line(2, { kind: 'relay', panel_id: 1, panel_name: '香港-1', inbound_id: 1, inbound_remark: 'vless-reality', protocol: 'vless', email: '李四', up: 6.2 * GB, down: 94.1 * GB, last_online: now - 2 * DAY, enable: false, auto_disabled: true, exit_kind: 'socks', exit_socks_id: 2, exit_socks_name: '台湾家宽', exit_label: 'SOCKS 台湾家宽' }),
  ], { sub_fetched_ua: 'Shadowrocket/2701 CFNetwork/3826 Darwin/24.6.0', sub_clients: 1, sub_ips: 1, monthly_fee: 50, last_payment: { amount: 50, paid_at: now - 20 * DAY } }),
  customer(3, '王五', '', 0, 3, [
    line(3, { kind: 'direct', panel_id: 3, panel_name: '日本-1', inbound_id: 1, inbound_remark: 'hy2', protocol: 'hysteria', email: '王五', up: 0.8 * GB, down: 12.9 * GB, last_online: now - 1_500_000 }),
  ], {
    sub_fetched_ua: 'SFA/1.12.4 (sing-box 1.12.4)',
    sub_clients: 3,
    sub_ips: 5,
    monthly_fee: 45,
    // 外部订阅:出口代理商给的订阅地址,节点和自己的线路一起给
    upstreams: [{ id: 1, url: 'https://sub.example.org/api/v1/client/subscribe?token=demo', node_name: '美国 {n}', names: ['美国 1', '美国 2', '美国 3', '美国 4', '美国 5', '美国 6'], nodes: 6, skipped: 0, userinfo: null, ok_at: now - 420_000, tried_at: now - 420_000, error: '' }],
  }),
];

const c = (email, used, extra = {}) => ({ email, enable: true, up: used * 0.07 * GB, down: used * 0.93 * GB, total_bytes: 0, expiry_ms: 0, last_online: now - 240_000, ...extra });
const details = {
  1: { panel: { id: 1, name: '香港-1' }, fetched_at: now - 5000, unattached: [], inbounds: [
    { id: 1, remark: 'vless-reality', protocol: 'vless', port: 443, enable: true, transport: 'tcp / reality', clients: [c('张三', 23.7), c('李四', 100.3, { enable: false }), c('赵六', 8.2)] },
    { id: 2, remark: 'hy2', protocol: 'hysteria', port: 8443, enable: true, transport: 'hysteria / tls', clients: [c('张三-2', 6.0), c('钱七', 41.5, { last_online: now - 3 * DAY })] },
  ] },
  2: { panel: { id: 2, name: '美国-1' }, fetched_at: now - 5000, unattached: [], inbounds: [
    { id: 1, remark: 'vless-reality', protocol: 'vless', port: 443, enable: true, transport: 'tcp / reality', clients: [c('张三', 33.7), c('孙八', 2.4)] },
    { id: 2, remark: 'hy2', protocol: 'hysteria', port: 8443, enable: true, transport: 'hysteria / tls', clients: [c('周九', 17.9)] },
    { id: 3, remark: 'socks-in', protocol: 'mixed', port: 31080, enable: true, transport: 'tcp', clients: [] },
  ] },
  3: { panel: { id: 3, name: '日本-1' }, fetched_at: now - 5000, unattached: [], inbounds: [
    { id: 1, remark: 'hy2', protocol: 'hysteria', port: 8443, enable: true, transport: 'hysteria / tls', clients: [c('王五', 13.7)] },
    { id: 2, remark: 'socks-in', protocol: 'mixed', port: 31825, enable: true, transport: 'tcp', clients: [] },
  ] },
};

// 面板 / SOCKS 上的线路数、入站能不能挂客户端,从上面的数据算出来
const lines = customers.flatMap((x) => x.lines);
// 面板上的客户端是哪位客户的线路(按面板 + email 对上)
for (const [pid, d] of Object.entries(details)) for (const ib of d.inbounds) for (const cl of ib.clients) {
  const l = lines.find((x) => x.panel_id === Number(pid) && x.email === cl.email);
  cl.customer = l ? { id: l.customer_id, name: customers.find((x) => x.id === l.customer_id).name } : null;
}
// 出口规则弹窗下面列的「面板上手配的规则」(张三在香港-1 上那条线路)
const panelRules = {
  2: [
    { key: '1a2b3c4d5e6f7081', when: { domain: ['geosite:google'] }, to: { kind: 'socks', tag: 'socks-us', address: 'isp-us.example.net:10002', socks_id: 1 }, active: true, users: 1, own: true, takeover: { domain: ['geosite:google'], ip: [], port: '', network: '', to: { kind: 'socks', socks_id: 1 } }, why: '' },
    { key: '2b3c4d5e6f708192', when: { domain: ['geosite:openai'] }, to: { kind: 'proxy', tag: 'sg-vless', address: 'sg.example.com:443' }, active: true, users: 1, own: true, takeover: null, why: '出站「sg-vless」是 vless 协议,xui-hub 的规则只支持 SOCKS、直出、拦截' },
    { key: '3c4d5e6f708192a3', when: { ip: ['geoip:telegram'] }, to: { kind: 'block', tag: 'blocked' }, active: true, users: 3, own: false, takeover: null, why: '点名了 3 个客户端,只能去 3x-ui 里改' },
  ],
};
for (const l of lines) Object.assign(l, { panel_node_name: panels.find((x) => x.id === l.panel_id)?.node_name ?? '', panel_ratio: 1, traffic_ratio: null, ratio: 1, used_up: l.up, used_down: l.down });
for (const x of panels) Object.assign(x, { line_count: lines.filter((l) => l.panel_id === x.id).length, exit_line_count: lines.filter((l) => l.exit_panel_id === x.id).length, customer_count: new Set(lines.filter((l) => l.panel_id === x.id).map((l) => l.customer_id)).size });
for (const x of socks) {
  // 和服务端一样:used_by = xui-hub 让它当出口的(出口 / 出口规则);seen_by 再加上面板路由规则指向它的
  const managed = (l) => l.exit_socks_id === x.id || l.rules.some((r) => r.to.socks_id === x.id);
  const using = lines.filter((l) => managed(l) || l.routes?.some((h) => h.to.socks_id === x.id));
  const users = customers.filter((c) => using.some((l) => l.customer_id === c.id)).map((c) => ({ id: c.id, name: c.name, lines: using.filter((l) => l.customer_id === c.id).length }));
  Object.assign(x, { used_by: lines.filter(managed).length, seen_by: using.length, customers: users.length, users });
}
for (const d of Object.values(details)) for (const i of d.inbounds) i.accepts_clients = i.protocol !== 'mixed';

// 面板上的 geo 库(出口规则里「浏览 geo 分类」用):几个常见分类,条目只给 netflix 的
const cat = (code, entries, attributes = []) => ({ code, entries, attributes });
const geo = {
  'geosite.dat': [
    cat('amazon', 196, ['cn']), cat('anthropic', 19), cat('apple', 312, ['cn']), cat('bilibili', 64, ['ads']), cat('category-ads-all', 200546), cat('cn', 110249),
    cat('disney', 225), cat('facebook', 98), cat('github', 41), cat('google', 1077, ['!cn', 'ads', 'cn']), cat('hbo', 37), cat('instagram', 12),
    cat('netflix', 16), cat('openai', 25), cat('primevideo', 26), cat('spotify', 33), cat('steam', 58, ['cn']), cat('telegram', 21), cat('tiktok', 74), cat('twitter', 31), cat('youtube', 178),
  ],
  'geoip.dat': [cat('cn', 10011), cat('google', 8562), cat('netflix', 122), cat('private', 28), cat('telegram', 12)],
};
const netflix = ['full:netflix.com.edgesuite.net', 'fast.com', 'netflix.ca', 'netflix.com', 'netflix.net', 'netflixinvestor.com', 'netflixtechblog.com', 'nflxext.com', 'nflximg.com', 'nflximg.net', 'nflxsearch.net', 'nflxso.net', 'nflxvideo.net', 'netflixdnstest0.com', 'netflixdnstest1.com', 'netflixdnstest2.com']
  .map((v) => (v.startsWith('full:') ? { kind: 'full', value: v.slice(5) } : { kind: 'domain', value: v }));

// 账本、流量、日志、设置页用的演示数据
const pay = (id, customer_id, customer_name, amount, ago, months, note = '', extra = {}) => ({ id, customer_id, customer_name, amount, paid_at: now - ago * DAY, months, days: 0, expire_before: now - ago * DAY, expire_after: now - ago * DAY + months * 30 * DAY, note, created_at: now - ago * DAY, ...extra });
const payments = [
  pay(11, 1, '张三', 30, 12, 1, '微信'),
  pay(12, 2, '李四', 50, 20, 1, '支付宝'),
  pay(13, 3, '王五', 45, 27, 1),
  pay(14, 1, '张三', 30, 42, 1, '微信'),
  pay(15, 3, '王五', 45, 58, 1),
  pay(16, 9, '老客户 A', 120, 95, 3, '', { customer_deleted: true }),
];
const noLink = { customer_id: null, customer_name: '', customer_deleted: false, panel_id: null, panel_name: '', panel_deleted: false, socks_id: null, socks_name: '', socks_deleted: false };
const entry = (id, kind, amount, ago, category, note = '', link = {}) => ({ id, kind, amount, at: now - ago * DAY, category, note, ...noLink, ...link, created_at: now - ago * DAY });
const entries = [
  entry(21, 'expense', 45, 4, '服务器', '月付', { panel_id: 2, panel_name: '美国-1' }),
  entry(22, 'income', 20, 16, '安装费', '', { customer_id: 2, customer_name: '李四' }),
  entry(23, 'expense', 12, 33, '域名'),
];
const oplog = [
  { id: 51, at: now - 3 * 3_600_000, actor: '后台', ip: '203.0.113.8', action: 'POST /customers/:id/lines', summary: '给「王五」开线路:日本-1 · 王五', ok: true, error: '', customer_id: 3 },
  { id: 50, at: now - 5 * 3_600_000, actor: '令牌「发卡站」', ip: '198.51.100.140', action: 'POST /customers/:id/renew', summary: '给「张三」续费 1 个月;收款 30', ok: true, error: '', customer_id: 1 },
  { id: 49, at: now - DAY, actor: '后台', ip: '203.0.113.8', action: 'PATCH /panels/:id', summary: '修改面板「美国-1」:标签 美国 → 美国、便宜', ok: true, error: '', customer_id: null },
  { id: 48, at: now - DAY - 3_600_000, actor: 'MCP · 令牌「发卡站」/ Claude', ip: '203.0.113.8', action: 'POST /customers', summary: '新建客户「李四」:额度 100 GB;月费 50', ok: true, error: '', customer_id: 2 },
  { id: 47, at: now - 2 * DAY, actor: '后台', ip: '203.0.113.8', action: 'POST /customers/:id/lines', summary: '给「王五」开线路:面板「备用-2」', ok: false, error: '连接失败:超时', customer_id: 3 },
];
const settings = { telegram: { token: '', chat_id: '' }, webhook: { url: '' }, feishu: { url: '', secret: '' }, notify: { panel_down: true, panel_down_after: 3, socks_down: true, socks_down_after: 3, customer_disabled: true, expiring: true, expiring_days: 3, asset_expiring: true, asset_expiring_days: 7, quota_warn: true, quota_warn_pct: 80, monthly_reset: true, sub_share: true, sub_share_ips: 5 }, backup: { daily: false, remote: { endpoint: '', region: '', bucket: '', access_key: '', secret_key: '', prefix: '', keep_days: 30 } } };
function traffic(by, days, id) {
  const dayList = Array.from({ length: days }, (_, i) => { const d = new Date(now); d.setDate(d.getDate() - (days - 1 - i)); return d.toISOString().slice(0, 10); });
  const wave = (seed, scale) => dayList.map((_, i) => Math.round((0.55 + 0.45 * Math.sin((i + seed) * 0.9) + 0.2 * Math.sin((i + seed) * 2.3)) * scale * GB));
  const subjects = by === 'customer'
    ? customers.map((x, i) => ({ id: x.id, name: x.name, deleted: false, daily: wave(i * 3, [1.6, 3.4, 0.5][i]) }))
    : panels.map((x, i) => ({ id: x.id, name: x.name, deleted: false, daily: wave(i * 5, [2.8, 1.6, 0.6][i]) }));
  const rows = subjects.filter((r) => id == null || r.id === id).map((r) => ({ ...r, up: Math.round(r.daily.reduce((a, v) => a + v, 0) * 0.07), down: Math.round(r.daily.reduce((a, v) => a + v, 0) * 0.93) }));
  const total = { up: dayList.map((_, i) => Math.round(rows.reduce((a, r) => a + r.daily[i], 0) * 0.07)), down: dayList.map((_, i) => Math.round(rows.reduce((a, r) => a + r.daily[i], 0) * 0.93)) };
  return { by, id: id ?? null, days: dayList, total, rows };
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.png': 'image/png', '.svg': 'image/svg+xml' };
createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  const p = url.pathname;
  // 面板 / SOCKS 续费:按月顺延(演示用,按 30 天一个月算),付了钱记一笔支出
  const rm = req.method === 'POST' && p.match(/^\/api\/(panels|socks)\/(\d+)\/renew$/);
  if (rm) {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const b = JSON.parse(raw || '{}');
      const kind = rm[1] === 'panels' ? 'panel' : 'socks';
      const it = (kind === 'panel' ? panels : socks).find((x) => x.id === Number(rm[2]));
      const before = it.expire_at;
      it.expire_at = Math.max(before, now) + (b.months ? b.months * 30 : b.days) * DAY;
      const entry = b.amount ? { id: 900 + entries.length, kind: 'expense', amount: b.amount, at: b.paid_at ?? now, category: b.category ?? '', note: b.note ?? '', customer_id: null, customer_name: '', customer_deleted: false, panel_id: kind === 'panel' ? it.id : null, panel_name: kind === 'panel' ? it.name : '', panel_deleted: false, socks_id: kind === 'socks' ? it.id : null, socks_name: kind === 'socks' ? it.name : '', socks_deleted: false, created_at: now } : null;
      if (entry) entries.unshift(entry);
      json({ kind, id: it.id, name: it.name, months: b.months ?? 0, days: b.days ?? 0, expire_before: before, expire_after: it.expire_at, entry, [kind]: it });
    });
    return;
  }
  // 卸载面板:连不上的(check_error)只删记录,别的当成删掉了面板上的客户端(演示用)
  const um = req.method === 'POST' && p.match(/^\/api\/panels\/(\d+)\/uninstall$/);
  if (um) {
    const it = panels.find((x) => x.id === Number(um[1]));
    const mine = lines.filter((l) => l.panel_id === it.id);
    panels.splice(panels.indexOf(it), 1);
    for (const c of customers) c.lines = c.lines.filter((l) => l.panel_id !== it.id);
    for (const l of mine) lines.splice(lines.indexOf(l), 1);
    const remote = !mine.length ? 'none' : it.check_error ? 'unreachable' : 'deleted';
    return json({ name: it.name, lines: mine.length, customers: new Set(mine.map((l) => l.customer_id)).size, remote, clients_deleted: remote === 'deleted' ? mine.length : 0, error: remote === 'unreachable' ? it.check_error : '' });
  }
  let m0;
  if (p === '/api/session') return json({ auth_required: true, logged_in: true });
  if (p === '/api/customers') return json(customers);
  if (p === '/api/panels' || p === '/api/panels/geo' || p === '/api/panels/check') return json(panels);
  if (p === '/api/socks' || p === '/api/socks/geo') return json(socks);
  if (p === '/api/payments') return json(payments);
  if ((m0 = p.match(/^\/api\/customers\/(\d+)\/payments$/))) return json(payments.filter((x) => x.customer_id === Number(m0[1])));
  if (p === '/api/ledger') { const c = Number(url.searchParams.get('customer_id')); return json(c ? entries.filter((e) => e.customer_id === c) : entries); }
  if (p === '/api/oplog') return json({ rows: oplog, more: false });
  // 改一笔收支:把请求体并进去(演示用,不校验)
  if (req.method === 'PATCH' && (m0 = p.match(/^\/api\/(ledger|payments)\/(\d+)$/))) {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const list = m0[1] === 'ledger' ? entries : payments;
      const row = list.find((x) => x.id === Number(m0[2]));
      if (row) Object.assign(row, Object.fromEntries(Object.entries(JSON.parse(raw || '{}')).filter(([, v]) => v !== undefined)));
      json(row ?? {});
    });
    return;
  }
  // 改客户:把请求体并进去(演示用,不校验);分流规则传 null = 清空;paused = 暂停 / 恢复,线路跟着停 / 启用
  if (req.method === 'PATCH' && (m0 = p.match(/^\/api\/customers\/(\d+)$/))) {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const c = customers.find((x) => x.id === Number(m0[1]));
      const body = JSON.parse(raw || '{}');
      const { paused, ...rest } = body;
      const ops = [];
      if (c) Object.assign(c, rest, 'sub_rules' in body ? { sub_rules: body.sub_rules ?? { groups: [], rules: [] } } : {});
      if (c && typeof paused === 'boolean' && paused !== !!c.paused_at) {
        c.paused_at = paused ? Date.now() : 0;
        c.state = paused ? 'paused' : 'active';
        for (const l of c.lines) {
          if (paused ? !l.enable : !l.auto_disabled) continue;
          Object.assign(l, { enable: !paused, auto_disabled: paused });
          ops.push({ customer_id: c.id, customer: c.name, panel: l.panel_name, email: l.email, action: paused ? 'disable' : 'enable', ok: true });
        }
      }
      json({ ...(c ?? {}), ops });
    });
    return;
  }
  // 线路单独设倍率:这条线路按新倍率现算,客户已用跟着重算
  if (req.method === 'PATCH' && (m0 = p.match(/^\/api\/customers\/(\d+)\/lines\/(\d+)$/))) {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      const c = customers.find((x) => x.id === Number(m0[1]));
      const l = c?.lines.find((x) => x.id === Number(m0[2]));
      if (!l) return json({});
      if (body.node_name !== undefined) l.node_name = body.node_name;
      if (body.traffic_ratio !== undefined) {
        l.traffic_ratio = body.traffic_ratio;
        l.ratio = body.traffic_ratio ?? l.panel_ratio;
        Object.assign(l, { used_up: Math.round(l.up * l.ratio), used_down: Math.round(l.down * l.ratio) });
        c.used_up = c.lines.reduce((s, x) => s + x.used_up, 0);
        c.used_down = c.lines.reduce((s, x) => s + x.used_down, 0);
        c.used = c.used_up + c.used_down;
      }
      json({ ...l, ops: [] });
    });
    return;
  }
  // 开关访问日志;客户的访问记录
  if (req.method === 'PUT' && (m0 = p.match(/^\/api\/panels\/(\d+)\/access-log$/))) {
    const it = panels.find((x) => x.id === Number(m0[1]));
    it.access_log = !it.access_log;
    return json(it);
  }
  if (/^\/api\/customers\/\d+\/visits$/.test(p)) {
    const q = url.searchParams.get('q') ?? '';
    const hosts = ['www.youtube.com', 'i.ytimg.com', 'github.com', 'chatgpt.com', 'www.google.com', 'web.telegram.org', 'www.netflix.com', '198.51.100.40'];
    const rows = hosts.map((host, i) => ({ host, hits: 3 + ((i * 7) % 23), last_at: now - i * 1_500_000, panel_id: 1 + (i % 2), panel_name: panels[i % 2].name }));
    return json({ days: 7, rows: rows.filter((r) => r.host.includes(q)), more: false });
  }
  if (p === '/api/settings') return json(settings);
  if (p === '/api/traffic') return json(traffic(url.searchParams.get('by') ?? 'customer', Number(url.searchParams.get('days') ?? 30), url.searchParams.get('id') ? Number(url.searchParams.get('id')) : undefined));
  if (p === '/api/system/version') return json({ current: '1.21.0', latest: '1.21.0', update_available: false, method: 'auto', command: '', checked_at: now - 3_600_000, error: null, state: 'idle', log: '', release_url: '' });
  if (p === '/api/sub-templates') return json({ default: 'ACL4SSR_Online_Mini', templates: [] });
  if (p === '/api/tokens' || p === '/api/oauth/grants') return json([]);
  let m;
  if ((m = p.match(/^\/api\/customers\/\d+\/lines\/(\d+)\/panel-rules(?:\/([0-9a-f]{16})(\/adopt)?)?$/))) {
    const l = lines.find((x) => x.id === Number(m[1]));
    const list = panelRules[m[1]] ?? [];
    if (!m[2]) return json(list);
    const [rule] = list.splice(list.findIndex((r) => r.key === m[2]), 1);
    const hop = l.routes?.find((h) => JSON.stringify(h.when) === JSON.stringify(rule.when));
    if (m[3]) {
      l.rules.unshift(rule.takeover);
      if (hop) hop.origin = 'xui';
    } else if (hop) l.routes.splice(l.routes.indexOf(hop), 1);
    return json({ rule, line: l });
  }
  if ((m = p.match(/^\/api\/panels\/(\d+)\/inbounds$/))) return json(details[m[1]]);
  if ((m = p.match(/^\/api\/panels\/(\d+)\/versions$/))) {
    const pn = panels.find((x) => x.id === Number(m[1]));
    return json({ panel: { current: pn.panel_version, latest: 'v3.11.0', update_available: pn.panel_version !== '3.11.0', channel: 'stable' }, xray: { current: pn.xray_version, state: 'running', error: '', available: ['v26.10.31', 'v26.10.21', 'v26.9.30', 'v26.9.9'] } });
  }
  if (/^\/api\/panels\/\d+\/geodata\/files$/.test(p))
    return json({ supported: true, files: Object.entries(geo).map(([name, cats]) => ({ name, kind: name.startsWith('geoip') ? 'ip' : 'site', size: name.startsWith('geoip') ? 16_570_425 : 11_391_470, modifiedAt: now - 3 * DAY, categories: cats.length })) });
  if (/^\/api\/panels\/\d+\/geodata\/categories$/.test(p)) return json({ supported: true, items: geo[url.searchParams.get('file')] ?? [] });
  if (/^\/api\/panels\/\d+\/geodata\/entries$/.test(p)) { const items = url.searchParams.get('code') === 'netflix' ? netflix : []; return json({ supported: true, total: items.length, items }); }
  if (/^\/api\/panels\/\d+\/geodata\/validate$/.test(p)) return json({ supported: true, issues: [] });
  if (p.startsWith('/api/')) return json({});
  const file = join(DIST, p === '/' ? 'index.html' : p);
  if (!existsSync(file)) { res.writeHead(200, { 'Content-Type': MIME['.html'] }); return res.end(readFileSync(join(DIST, 'index.html'))); }
  res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
}).listen(PORT, '127.0.0.1', () => console.log('mock on', PORT));
