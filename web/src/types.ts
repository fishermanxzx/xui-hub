// 与 server 返回结构对应。

export interface Panel {
  id: number;
  name: string;
  base_url: string;
  /** 节点名:这块面板上没单独设节点名的线路在订阅里用它;空 = 用面板生成的名字 */
  node_name: string;
  /** 标签(面板页 / 客户页按标签筛) */
  tags: string[];
  /** 流量倍率:这块面板上线路的计费用量 = 实际流量 × 倍率,默认 1 */
  traffic_ratio: number;
  created_at: number;
  /** 最近一次连通性检查 */
  checked_at: number | null;
  check_ok_at: number | null;
  check_error: string | null;
  /** 面板地址解析出的 IP(检查时更新) */
  ip: string | null;
  inbound_count: number | null;
  client_count: number | null;
  /** 最近一次检查读到的面板版本、Xray 内核版本和状态 */
  panel_version: string | null;
  xray_version: string | null;
  xray_state: string | null;
  /** 月成本,null = 没填;到期时间(毫秒),0 = 没填 */
  monthly_cost: number | null;
  expire_at: number;
  /** 记在这块面板上的客户线路数;拿它当落地出口的中转线路数 */
  line_count: number;
  exit_line_count: number;
  /** 有线路在这块面板上的客户数 */
  customer_count: number;
  /** 地理位置(面板页的地球):坐标 null = 还没定位;geo_manual = 手动填的;geo_error = 按 IP 没查到的原因 */
  geo_lat: number | null;
  geo_lng: number | null;
  geo_city: string;
  geo_country: string;
  geo_manual: boolean;
  geo_error: string;
  /** 面板的 Xray 现在记不记访问日志,null = 还没读到 */
  access_log: boolean | null;
}

/** 客户的访问记录:一小时里同一个网站合成一行 */
export interface Visit {
  host: string;
  hits: number;
  last_at: number;
  panel_id: number;
  panel_name: string;
}

/** 现从面板取的版本信息 */
export interface PanelVersions {
  panel: { current: string; latest: string | null; update_available: boolean; channel: string | null };
  xray: { current: string; state: string; error: string; available: string[] };
}

export interface UpdateStatus {
  runId: string;
  state: 'pending' | 'success' | 'failed' | string;
  exitCode: number;
}

export interface BatchPanelVersionItem {
  panel_id: number;
  panel_name: string;
  panel: { current: string; latest: string | null; update_available: boolean; channel: string | null } | null;
  xray: { current: string; state: string; error: string; available: string[] } | null;
  error: string;
}

export interface BatchVersionsResult {
  items: BatchPanelVersionItem[];
  xray_versions: string[];
}

export type BatchUpgradeKind = 'panel' | 'xray';
export type BatchUpgradeItemStatus = 'pending' | 'running' | 'restarting' | 'success' | 'failed' | 'skipped';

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
  target_version: string;
  status: 'running' | 'done';
  cancelled: boolean;
  concurrency: number;
  created_at: number;
  finished_at: number | null;
  actor: string;
  items: BatchUpgradeItem[];
}

export interface PanelInput {
  name?: string;
  base_url?: string;
  token?: string;
  monthly_cost?: number | null;
  expire_at?: number;
  node_name?: string;
  tags?: string[];
  traffic_ratio?: number;
  /** 手动填的位置;null = 按 IP 自动查 */
  location?: { lat: number; lng: number; city: string } | null;
}

/** 改面板倍率前的预览:上面每位客户改完的已用、谁会超额 */
export interface RatioPreview {
  ratio_before: number;
  ratio: number;
  /** 改完会从没超额变成超额的人数 */
  over_after: number;
  customers: { id: number; name: string; quota_bytes: number; used_before: number; used_after: number; over_before: boolean; over_after: boolean }[];
}

/** 几块面板一起改倍率前的预览 */
export interface BatchRatioPreview {
  ratio: number;
  panels: { id: number; name: string; ratio_before: number }[];
  over_after: number;
  customers: RatioPreview['customers'];
}

export interface PanelClient {
  email: string;
  enable: boolean;
  up: number;
  down: number;
  total_bytes: number;
  expiry_ms: number;
  last_online: number;
  /** 是哪位客户的线路;null = 还没归到任何客户 */
  customer: { id: number; name: string } | null;
}

export interface PanelInbound {
  id: number;
  remark: string;
  protocol: string;
  port: number;
  enable: boolean;
  /** 这种协议的入站能不能挂客户端 */
  accepts_clients: boolean;
  transport: string;
  clients: PanelClient[];
}

export interface PanelDetail {
  panel: { id: number; name: string };
  fetched_at: number;
  inbounds: PanelInbound[];
  unattached: PanelClient[];
}

export interface SocksCheck {
  at: number;
  ok: boolean;
  ms: number;
  /** 出口 IP 与地区;测不通时是上次测出来的 */
  ip: string | null;
  loc: string | null;
  error: string | null;
  /** 上次测通的时间;连续测不通了几次、从什么时候开始(通一次就清零) */
  ok_at: number | null;
  fail_count: number;
  fail_since: number | null;
}

export interface Socks {
  id: number;
  name: string;
  host: string;
  port: number;
  username: string;
  has_password: boolean;
  remark: string;
  /** 月成本,null = 没填;到期时间(毫秒),0 = 没填 */
  monthly_cost: number | null;
  expire_at: number;
  created_at: number;
  updated_at: number;
  check: SocksCheck | null;
  /** xui-hub 让它当出口的线路数(出口是它,或出口规则里用了它);不为 0 时不能删 */
  used_by: number;
  /** 用到它的线路数,再加上面板上读到的分流规则指向它的(含 3x-ui 里手配的);customers / users 按这些算 */
  seen_by: number;
  /** seen_by 这些线路属于几位客户 */
  customers: number;
  /** 是哪几位客户,各有几条线路用到它(按名字排) */
  users: { id: number; name: string; lines: number }[];
  /** 地理位置(SOCKS 页的地球,按出口 IP 查):坐标 null = 还没定位;geo_manual = 手动填的;geo_error = 没查到的原因 */
  geo_lat: number | null;
  geo_lng: number | null;
  geo_city: string;
  geo_country: string;
  geo_manual: boolean;
  geo_error: string;
}

export interface SocksInput {
  name?: string;
  /** 新建必填;修改时留空 = 不改 */
  address?: string;
  remark?: string;
  monthly_cost?: number | null;
  expire_at?: number;
  /** 手动填的位置;null = 按出口 IP 自动查 */
  location?: { lat: number; lng: number; city: string } | null;
}

export type ClientProtocol = 'vless' | 'hy2';

export type LineKind = 'direct' | 'relay';
export type CustomerState = 'active' | 'paused' | 'expired' | 'over_quota';

/** 面板路由规则里线路的一个出口(见 server/src/lines/routes.ts) */
export interface RouteHop {
  /** 条件:domain / ip / port / network / protocol / source / sourcePort / attrs;空 = 其余流量 */
  when: Record<string, string[]>;
  to: { kind: 'direct' | 'block' | 'socks' | 'proxy' | 'balancer' | 'unknown'; tag: string; address?: string; socks_id?: number };
  fallback: boolean;
  /** 点名这个客户端的规则归谁管:xui = xui-hub 写的;own = 面板上手配、只点名他的;shared = 点名了多个客户端的。入站的兜底没有 */
  origin?: 'xui' | 'own' | 'shared';
}

/** 面板上手配的、点名某条线路的规则(不归 xui-hub 管),出口规则弹窗里列出来 */
export interface PanelRule {
  /** 认这条规则用的指纹,删除 / 接管时带上 */
  key: string;
  when: Record<string, string[]>;
  to: RouteHop['to'];
  /** 排在接住他全部流量的规则后面的不生效 */
  active: boolean;
  /** 点名了几个客户端 */
  users: number;
  /** 只点名他的:能删 */
  own: boolean;
  /** 能接管时,接管后变成的出口规则 */
  takeover: LineRule | null;
  /** 不能接管(或不能删)的原因 */
  why: string;
}

/** 在 xui-hub 里给线路配的出口规则(写到面板的 Xray 路由) */
export interface LineRule {
  domain: string[];
  ip: string[];
  port: string;
  network: string;
  to: { kind: 'socks'; socks_id: number } | { kind: 'direct' } | { kind: 'block' };
}

export interface Line {
  id: number;
  customer_id: number;
  kind: LineKind;
  panel_id: number;
  panel_name: string;
  inbound_id: number;
  inbound_remark: string;
  protocol: string;
  email: string;
  exit_kind: 'panel' | 'socks' | null;
  exit_panel_id: number | null;
  exit_panel_name: string | null;
  exit_port: number | null;
  exit_socks_id: number | null;
  exit_socks_name: string | null;
  exit_label: string;
  /** 自定义节点名:订阅里代替面板生成的名字,空 = 跟着面板的节点名 */
  node_name: string;
  /** 线路所在面板的节点名:线路自己没设时用它;也空 = 用面板生成的名字 */
  panel_node_name: string;
  created_at: number;
  /** 最近一次同步到的客户端流量与状态 */
  up: number;
  down: number;
  /** 所在面板的流量倍率 */
  panel_ratio: number;
  /** 线路自己设的流量倍率;null = 跟着面板 */
  traffic_ratio: number | null;
  /** 不计流量:这条线路的流量不算进客户的已用和额度(ratio 是 0) */
  uncounted: boolean;
  /** 实际用的倍率(不计流量是 0;否则自己设了用自己的,没设用面板的);本期计费用量 = up / down × 它 */
  ratio: number;
  used_up: number;
  used_down: number;
  enable: boolean;
  auto_disabled: boolean;
  last_online: number;
  synced_at: number | null;
  /** 面板上实际的出口(按路由规则顺序,每分钟同步时读);null = 还没读到 */
  routes: RouteHop[] | null;
  routes_at: number;
  /** 在 xui-hub 里配的出口规则;没命中的流量走原来的出口 */
  rules: LineRule[];
}

/** 客户的一个外部订阅(别处的订阅地址) */
export interface Upstream {
  id: number;
  url: string;
  /** 节点名:空 = 用对方的;可带 {name}(原名)/ {n}(序号) */
  node_name: string;
  /** 订阅里的节点名(改名之后的,最多 100 个) */
  names: string[];
  /** 上次成功取到的节点数(取不到时照常用这些) */
  nodes: number;
  /** 认不出协议、没出的节点数 */
  skipped: number;
  /** 那边给的流量和到期(字节 / 秒) */
  userinfo: { upload: number; download: number; total: number; expire: number } | null;
  ok_at: number;
  tried_at: number;
  /** 上次没取到的原因,成功了为空 */
  error: string;
}

/** 外部订阅的用法:merge = 和自己线路的一起给;replace = 只给外部订阅的;own = 只给自己线路的(外部订阅先停着) */
export type UpstreamMode = 'merge' | 'replace' | 'own';

export interface Customer {
  id: number;
  name: string;
  remark: string;
  /** 总额度(字节),0 = 不限 */
  quota_bytes: number;
  /** 到期时间(毫秒),0 = 不限期 */
  expire_at: number;
  /** 每月几号清零流量(1-28),0 = 不清零 */
  reset_day: number;
  last_reset_at: number;
  /** 下次按月重置流量的时间(毫秒),0 = 没开 */
  next_reset_at: number;
  /** Clash 订阅模板:'' = 默认,内置模板 id,或自定义 https 地址 */
  sub_template: string;
  /** 分流规则:这位客户的订阅里单独加的分组和规则(Clash / sing-box) */
  sub_rules: SubRules;
  /** 能拉订阅的设备数上限,0 = 不限 */
  limit_devices: number;
  /** 月费,null = 没填;只用来记账 */
  monthly_fee: number | null;
  /** 暂停的时间(毫秒),0 = 没暂停 */
  paused_at: number;
  /** 结转的实际流量(删掉的线路、面板上清零前的计数、手动调整),清零时一起清;可以是负数 */
  carried_up: number;
  carried_down: number;
  /** 结转的计费用量(结转时按当时那块面板的倍率折好的) */
  carried_used_up: number;
  carried_used_down: number;
  /** 订阅链接 /sub/<token> 里的 token */
  sub_token: string;
  /** 订阅链接;未配置 SUB_BASE_URL 时为 null,前端用当前地址拼 */
  sub_url: string | null;
  /** 自定义订阅链接(路径 + 参数),访问它们和访问订阅链接一样 */
  sub_links: string[];
  /** 外部订阅 */
  upstreams: Upstream[];
  /** merge = 外部订阅的节点和线路的一起给;replace = 只给外部订阅的 */
  upstream_mode: UpstreamMode;
  /** 订阅里的流量和到期用外部订阅给的 */
  upstream_userinfo: boolean;
  sub_fetched_at: number | null;
  sub_fetched_ua: string | null;
  /** 近几天拉订阅用过几个客户端(按 UA 区分)、来自几个 IP */
  sub_clients: number;
  sub_ips: number;
  /** 近 24 小时拉订阅的 IP 数 */
  sub_ips_day: number;
  /** 拉过订阅的设备数 */
  sub_devices: number;
  /** 最近一笔收款(金额大于 0 的);没有为 null */
  last_payment: { amount: number; paid_at: number } | null;
  created_at: number;
  updated_at: number;
  lines: Line[];
  /** 本期实际流量 = 各线路 + 结转 */
  actual_up: number;
  actual_down: number;
  actual_used: number;
  /** 本期计费用量 = 各线路实际流量 × 所在面板的倍率 + 结转(订阅里显示的、额度判断用的) */
  used_up: number;
  used_down: number;
  used: number;
  state: CustomerState;
}

export interface SubFetch {
  at: number;
  customer_id: number;
  target: string;
  status: number;
  ua: string;
  ip: string;
}

/** 拉过订阅的一台设备(按 UA 区分) */
export interface SubDevice {
  id: number;
  customer_id: number;
  ua: string;
  ip: string;
  first_at: number;
  last_at: number;
}

export type SubGroupType = 'select' | 'url-test' | 'fallback';

/** 分流规则里的自建分组:客户在客户端里能看到、能切换 */
export interface SubGroup {
  name: string;
  type: SubGroupType;
  /** 线路 id */
  lines: number[];
  /** 专用:组里的线路不放进节点选择、自动选择等其它分组 */
  exclusive?: boolean;
}

export type SubTarget = { kind: 'line'; line_id: number } | { kind: 'group'; name: string } | { kind: 'proxy' } | { kind: 'direct' } | { kind: 'reject' };

export interface SubRule {
  /** 域名(连同子域名)、full:完整域名、keyword:关键词、IP / 网段 */
  match: string[];
  to: SubTarget;
}

export interface SubRules {
  groups: SubGroup[];
  rules: SubRule[];
}

export interface CustomerInput {
  name?: string;
  remark?: string;
  quota_bytes?: number;
  expire_at?: number;
  reset_day?: number;
  sub_template?: string;
  /** 整组替换;null = 清掉 */
  sub_rules?: SubRules | null;
  limit_devices?: number;
  monthly_fee?: number | null;
  /** true = 暂停,false = 恢复 */
  paused?: boolean;
  sub_links?: string[];
  upstreams?: { url: string; node_name?: string }[];
  upstream_mode?: UpstreamMode;
  upstream_userinfo?: boolean;
}

export interface SubTemplate {
  id: string;
  name: string;
  desc: string;
}

/** 把面板上已有的客户端归到客户名下 */
export interface ImportResult {
  lines: Line[];
  failed: { email: string; error: string }[];
  customer: Customer;
}

export interface Settings {
  telegram: { token: string; chat_id: string };
  webhook: { url: string };
  /** 飞书(Lark)群机器人 */
  feishu: { url: string; secret: string };
  notify: {
    panel_down: boolean;
    panel_down_after: number;
    socks_down: boolean;
    socks_down_after: number;
    customer_disabled: boolean;
    expiring: boolean;
    expiring_days: number;
    /** 面板 / SOCKS 快到期(提前几天) */
    asset_expiring: boolean;
    asset_expiring_days: number;
    quota_warn: boolean;
    quota_warn_pct: number;
    monthly_reset: boolean;
    sub_share: boolean;
    sub_share_ips: number;
  };
  backup: {
    daily: boolean;
    /** 异地备份(S3 兼容对象存储) */
    remote: { endpoint: string; region: string; bucket: string; access_key: string; secret_key: string; prefix: string; keep_days: number };
  };
}

export interface RemoteFile {
  key: string;
  size: number;
  at: number;
}
export interface RemoteStatus {
  at: number;
  ok: boolean;
  key?: string;
  size?: number;
  error?: string;
}
export interface RemoteBackups {
  enabled: boolean;
  last: RemoteStatus | null;
  files: RemoteFile[];
}
export interface RemoteResult {
  key: string;
  size: number;
  deleted: number;
}

/** 开放 API 的令牌;token(明文)只在创建时返回 */
export interface ApiToken {
  id: number;
  name: string;
  hint: string;
  created_at: number;
  last_used_at: number | null;
  token?: string;
}

/** 经 OAuth 授权过的 MCP 应用 */
export interface OAuthGrant {
  id: number;
  client_id: string;
  client_name: string;
  created_at: number;
  last_used_at: number | null;
}

export interface BackupInfo {
  version: number;
  panels: number;
  customers: number;
  lines: number;
  restarting: boolean;
}

export interface EnforceOp {
  customer_id: number;
  customer: string;
  panel: string;
  email: string;
  action: 'disable' | 'enable';
  ok: boolean;
  error?: string;
}

/** 开线路的请求:直连选面板 + 入站;中转再选出口 */
export interface OpenLineInput {
  kind: LineKind;
  panel_id: number;
  inbound: { id?: number; protocol?: ClientProtocol };
  exit?: { kind: 'socks'; socks_id: number };
  node_name?: string;
  /** 出口规则,和出口一起写到面板 */
  rules?: LineRule[];
}

export interface OpenedLine {
  line: Line;
  links: string[];
  created: { inbound: string | null };
}

export interface CreatedClient {
  email: string;
  protocol: 'vless' | 'hysteria';
  inbound: { id: number; remark: string; port: number; created: boolean };
  links: string[];
}

export type TrafficBy = 'customer' | 'panel';

export interface TrafficRow {
  /** 客户 / 面板的 id(没归入客户的那一行是 0) */
  id: number;
  name: string;
  deleted: boolean;
  /** 面板是卸载掉的,name 是卸载时的名字 */
  uninstalled: boolean;
  up: number;
  down: number;
  /** 每天的上行 + 下行,和 days 一一对应 */
  daily: number[];
}

/** 流量统计:days 从早到晚,total 是每天的合计,rows 按用量从大到小 */
export interface TrafficReport {
  by: TrafficBy;
  id: number | null;
  days: string[];
  total: { up: number[]; down: number[] };
  rows: TrafficRow[];
}

/** xui-hub 自己的版本信息 */
export interface UpdateInfo {
  current: string;
  latest: string | null;
  update_available: boolean;
  /** auto = 后台里能直接更新;docker / manual = 要在服务器上执行 command */
  method: 'auto' | 'docker' | 'manual';
  command: string;
  checked_at: number | null;
  error: string | null;
  state: 'idle' | 'running' | 'failed';
  log: string;
  release_url: string;
}

// ---- 面板的 geo 库(Xray 目录里的 .dat):给出口规则挑分类 ----
/** site = geosite(域名库),ip = geoip(IP 库) */
export type GeoKind = 'site' | 'ip';
export interface GeoFile {
  name: string;
  kind: GeoKind | '';
  size: number;
  modifiedAt: number;
  categories: number;
  error?: string;
}
export interface GeoCategory {
  code: string;
  entries: number;
  attributes: string[];
}
export interface GeoEntry {
  kind: string;
  value: string;
}
export interface GeoIssue {
  token: string;
  reason: string;
  file?: string;
  code?: string;
}

/** 续费 / 收款记录 */
export interface Payment {
  id: number;
  customer_id: number;
  /** 客户现在的名字;客户删了是记的时候的名字 */
  customer_name: string;
  customer_deleted: boolean;
  /** 收了多少(负数 = 退款);null = 只续期没记钱 */
  amount: number | null;
  paid_at: number;
  /** 这笔续了几个月 / 几天;都是 0 = 只记收款 */
  months: number;
  days: number;
  expire_before: number;
  expire_after: number;
  note: string;
  created_at: number;
}

/** 自己记的收入 / 支出(不挂客户,如买服务器、域名) */
export type EntryKind = 'income' | 'expense';
export interface LedgerEntry {
  id: number;
  kind: EntryKind;
  /** 金额,总是正数;支出也是正数 */
  amount: number;
  /** 日期(毫秒) */
  at: number;
  /** 类别,如「服务器」;可以空 */
  category: string;
  note: string;
  /** 关联的客户(只有收入能关联);null = 没关联。名字是现在的,删了是记的时候的 */
  customer_id: number | null;
  customer_name: string;
  customer_deleted: boolean;
  /** 关联的面板 / SOCKS,最多一个 */
  panel_id: number | null;
  panel_name: string;
  panel_deleted: boolean;
  socks_id: number | null;
  socks_name: string;
  socks_deleted: boolean;
  created_at: number;
}
export interface EntryInput {
  kind: EntryKind;
  amount: number;
  at?: number;
  category?: string;
  note?: string;
  customer_id?: number | null;
  panel_id?: number | null;
  socks_id?: number | null;
}

export interface RenewInput {
  months?: number;
  days?: number;
  amount?: number | null;
  paid_at?: number;
  note?: string;
  reset_usage?: boolean;
}

/** 操作日志的一条 */
export interface OpLog {
  id: number;
  at: number;
  /** 后台 / 令牌「名字」/ MCP · 客户端 */
  actor: string;
  ip: string;
  /** 方法 + 路由 */
  action: string;
  summary: string;
  ok: boolean;
  error: string;
  customer_id: number | null;
}

/** 换出口:换成 SOCKS 页登记的代理,或直出 */
export type LineExitTarget = { kind: 'direct' } | { kind: 'socks'; socks_id: number };

/** 面板 / SOCKS 续费的结果 */
export interface AssetRenewal {
  kind: 'panel' | 'socks';
  id: number;
  name: string;
  months: number;
  days: number;
  expire_before: number;
  expire_after: number;
  /** 记下的那笔支出;没填金额 = null */
  entry: LedgerEntry | null;
}

export interface AssetRenewInput {
  months?: number;
  days?: number;
  amount?: number | null;
  paid_at?: number;
  category?: string;
  note?: string;
}

/** 卸载面板的结果 */
export interface UninstallResult {
  name: string;
  /** 从客户名下删掉的线路条数、涉及几位客户 */
  lines: number;
  customers: number;
  /** deleted = 面板上的客户端删掉了;unreachable = 连不上,只删了记录;skipped = 选了只删记录;none = 上面没线路 */
  remote: 'deleted' | 'unreachable' | 'skipped' | 'none';
  clients_deleted: number;
  /** 连不上的原因 */
  error: string;
}
