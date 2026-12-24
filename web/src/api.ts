import type { UninstallResult, AssetRenewal, AssetRenewInput, PanelRule, EntryInput, LedgerEntry, OpLog, Payment, RenewInput, RemoteBackups, RemoteResult, UpdateInfo, TrafficBy, TrafficReport, ApiToken, BackupInfo, OAuthGrant, ClientProtocol, CreatedClient, Customer, CustomerInput, EnforceOp, ImportResult, Line, OpenedLine, OpenLineInput, Panel, PanelDetail, PanelInput, PanelVersions, RatioPreview, BatchRatioPreview, BatchUpgradeJob, BatchUpgradeKind, BatchVersionsResult, Settings, Socks, SocksInput, SubDevice, SubFetch, SubTemplate, UpdateStatus, Visit, LineRule, GeoCategory, GeoEntry, GeoFile, GeoIssue, GeoKind, LineExitTarget } from './types';
import { locale } from './i18n';

let onUnauthorized: (() => void) | null = null;

export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorized = fn;
}

/**
 * 接口报的错。lost = 没拿到后台的结果:连接中途断了,或中间的代理 / CDN 回了自己的错误页(5xx、不是后台的 JSON)。
 * 这时后台可能照样做完了,改东西的操作要回头核对,不能直接当没成。
 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly lost: boolean,
  ) {
    super(message);
  }
}
export const isLost = (e: unknown) => e instanceof ApiError && e.lost;

/** 每个改东西的请求一个新 key:连接断了浏览器 / 代理把它再发一遍时,后台认得是同一个,不做第二遍 */
function requestKey(): string {
  try {
    return crypto.randomUUID();
  } catch {
    // 不是 https 打开的页面没有 randomUUID
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  }
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const rawBody = body instanceof Blob;
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      // 带上界面语言:服务端按它给出错误信息
      headers: {
        'Accept-Language': locale.value,
        ...(method !== 'GET' ? { 'Idempotency-Key': requestKey() } : {}),
        ...(body !== undefined ? { 'Content-Type': rawBody ? 'application/octet-stream' : 'application/json' } : {}),
      },
      body: body === undefined ? undefined : rawBody ? body : JSON.stringify(body),
    });
  } catch (e) {
    throw new ApiError(e instanceof Error ? e.message : String(e), 0, true);
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* 非 JSON 错误页 */
  }
  if (res.status === 401 && !url.endsWith('/login')) onUnauthorized?.();
  if (!res.ok) throw new ApiError(data?.error || text.slice(0, 200) || `HTTP ${res.status}`, res.status, res.status >= 500 && typeof data?.error !== 'string');
  return data as T;
}

export const api = {
  session: () => call<{ auth_required: boolean; logged_in: boolean }>('GET', '/api/session'),
  login: (password: string) => call('POST', '/api/login', { password }),
  logout: () => call('POST', '/api/logout'),

  panels: () => call<Panel[]>('GET', '/api/panels'),
  /** 面板列表,顺带按 IP 查还没定位的面板(地球打开时用) */
  panelsGeo: () => call<Panel[]>('GET', '/api/panels/geo'),
  createPanel: (body: PanelInput) => call<Panel>('POST', '/api/panels', body),
  updatePanel: (id: number, body: PanelInput) => call<Panel>('PATCH', `/api/panels/${id}`, body),
  /** 面板改成这个倍率之后,上面各位客户的已用会变成多少、谁会超额(只算不改) */
  panelRatioPreview: (id: number, ratio: number) => call<RatioPreview>('GET', `/api/panels/${id}/ratio-preview?${new URLSearchParams({ ratio: String(ratio) })}`),
  /** 几块面板一起改成 ratio:先预览谁会超额,再批量改(改完执行一次停用 / 恢复) */
  panelsRatioPreview: (ids: number[], ratio: number) => call<BatchRatioPreview>('POST', '/api/panels/ratio-preview', { panel_ids: ids, ratio }),
  batchPanelRatio: (ids: number[], ratio: number) => call<{ ratio: number; changed: number[]; panels: Panel[]; ops: EnforceOp[] }>('POST', '/api/panels/batch-ratio', { panel_ids: ids, ratio }),
  /** 一键改名:这块面板上的线路都用面板的节点名(清掉各自设的),只改订阅里显示的名字 */
  panelLineNames: (id: number) => call<{ changed: number; panel: Panel }>('POST', `/api/panels/${id}/line-names`),
  renewPanel: (id: number, body: AssetRenewInput) => call<AssetRenewal & { panel: Panel }>('POST', `/api/panels/${id}/renew`, body),
  /** 卸载面板:连得上先删掉线路在面板上的客户端,连不上只删记录;force = 不连面板只删记录 */
  uninstallPanel: (id: number, force = false) => call<UninstallResult>('POST', `/api/panels/${id}/uninstall`, { force }),
  checkPanels: () => call<Panel[]>('POST', '/api/panels/check'),
  checkPanel: (id: number) => call<Panel>('POST', `/api/panels/${id}/check`),
  panelInbounds: (id: number) => call<PanelDetail>('GET', `/api/panels/${id}/inbounds`),
  panelVersions: (id: number) => call<PanelVersions>('GET', `/api/panels/${id}/versions`),
  /** 重启面板和 Xray 内核,等两个都恢复才返回 */
  restartPanel: (id: number) => call<Panel>('POST', `/api/panels/${id}/restart`),
  /** 开 / 关面板的 Xray 访问日志,会重启 Xray */
  setAccessLog: (id: number, enabled: boolean) => call<Panel>('PUT', `/api/panels/${id}/access-log`, { enabled }),
  /** 切换 Xray 内核版本,面板会重启 Xray */
  installXray: (id: number, version: string) => call<Panel>('POST', `/api/panels/${id}/xray/${encodeURIComponent(version)}`),
  /** 让面板升级自己;之后轮询 updateStatus */
  upgradePanel: (id: number) => call<{ run_id: string }>('POST', `/api/panels/${id}/update`),
  updateStatus: (id: number) => call<UpdateStatus>('GET', `/api/panels/${id}/update-status`),
  /** 批量盘点所有面板的 3x-ui 与 Xray 版本 */
  panelsVersions: () => call<BatchVersionsResult>('GET', '/api/panels/versions'),
  /** 查当前 / 最近一次后台批量升级任务 */
  batchUpgradeStatus: () => call<{ job: BatchUpgradeJob | null }>('GET', '/api/panels/batch-upgrade'),
  /** 启动后台批量升级(panel = 3x-ui, xray = 切换 Xray 内核) */
  startBatchUpgrade: (body: { kind: BatchUpgradeKind; panel_ids: number[]; version?: string }) =>
    call<{ job: BatchUpgradeJob }>('POST', '/api/panels/batch-upgrade', body),
  /** 中止尚未开始的面板(进行中的会等到收尾) */
  cancelBatchUpgrade: (id: string) => call<{ job: BatchUpgradeJob }>('POST', `/api/panels/batch-upgrade/${encodeURIComponent(id)}/cancel`),

  createClient: (panelId: number, name: string, protocol: ClientProtocol) =>
    call<CreatedClient>('POST', `/api/panels/${panelId}/clients`, { name, protocol }),
  clientLinks: (panelId: number, email: string) => call<{ links: string[] }>('GET', `/api/panels/${panelId}/clients/${encodeURIComponent(email)}/links`),
  /** 这个 client 要是某位客户的线路,线路(和它的出口规则)一并删掉 */
  deleteClient: (panelId: number, email: string) => call<{ ok: boolean; line_removed: boolean }>('DELETE', `/api/panels/${panelId}/clients/${encodeURIComponent(email)}`),

  customers: () => call<Customer[]>('GET', '/api/customers'),
  createCustomer: (body: CustomerInput) => call<Customer>('POST', '/api/customers', body),
  /** 改了额度 / 到期会立刻执行停用 / 恢复,ops 是到面板上的操作结果 */
  updateCustomer: (id: number, body: CustomerInput) => call<Customer & { ops: EnforceOp[] }>('PATCH', `/api/customers/${id}`, body),
  /** 清零已用:各线路客户端在面板上的流量清零,超额停掉的随之恢复 */
  renew: (id: number, body: RenewInput) => call<Customer & { payment: Payment; failed: { line: string; error: string }[]; ops: EnforceOp[] }>('POST', `/api/customers/${id}/renew`, body),
  customerPayments: (id: number) => call<Payment[]>('GET', `/api/customers/${id}/payments`),
  addPayment: (id: number, body: { amount: number; paid_at?: number; note?: string }) => call<Payment>('POST', `/api/customers/${id}/payments`, body),
  payments: (from?: number, to?: number) => call<Payment[]>('GET', `/api/payments?${from != null ? `from=${from}` : ''}${to != null ? `&to=${to}` : ''}`),
  updatePayment: (id: number, body: { amount?: number | null; paid_at?: number; note?: string }) => call<Payment>('PATCH', `/api/payments/${id}`, body),
  deletePayment: (id: number) => call<{ ok: true }>('DELETE', `/api/payments/${id}`),
  /** customerId:只要关联了这位客户的 */
  ledger: (customerId?: number) => call<LedgerEntry[]>('GET', customerId ? `/api/ledger?customer_id=${customerId}` : '/api/ledger'),
  addLedgerEntry: (body: EntryInput) => call<LedgerEntry>('POST', '/api/ledger', body),
  updateLedgerEntry: (id: number, body: EntryInput) => call<LedgerEntry>('PATCH', `/api/ledger/${id}`, body),
  deleteLedgerEntry: (id: number) => call<{ ok: true }>('DELETE', `/api/ledger/${id}`),
  oplog: (q: { before?: number; customer_id?: number; q?: string; failed?: boolean }) => {
    const p = new URLSearchParams();
    if (q.before) p.set('before', String(q.before));
    if (q.customer_id) p.set('customer_id', String(q.customer_id));
    if (q.q) p.set('q', q.q);
    if (q.failed) p.set('failed', '1');
    return call<{ rows: OpLog[]; more: boolean }>('GET', `/api/oplog?${p}`);
  },
  resetUsage: (id: number) => call<Customer & { failed: { line: string; error: string }[]; ops: EnforceOp[] }>('POST', `/api/customers/${id}/reset-usage`),
  /** 重置订阅链接(换 token,旧链接立即失效) */
  resetSubToken: (id: number) => call<Customer>('POST', `/api/customers/${id}/sub-token`),
  /** 调整本期已用(实际流量,字节,可以是负数) */
  /** 在面板上重新启用一条停着的线路(客户正常时才行) */
  enableLine: (id: number, lineId: number) => call<Line>('POST', `/api/customers/${id}/lines/${lineId}/enable`),
  adjustUsage: (id: number, delta: { up?: number; down?: number }) => call<Customer & { ops: EnforceOp[] }>('POST', `/api/customers/${id}/adjust-usage`, delta),
  devices: (id: number) => call<SubDevice[]>('GET', `/api/customers/${id}/devices`),
  /** 删掉一台设备,名额让出来 */
  deleteDevice: (id: number, deviceId: number) => call('DELETE', `/api/customers/${id}/devices/${deviceId}`),
  subFetches: (id: number) => call<{ days: number; rows: SubFetch[] }>('GET', `/api/customers/${id}/sub-fetches`),
  /** 客户访问了哪些网站,新的在前 */
  visits: (id: number, q: string, offset: number) => call<{ days: number; rows: Visit[]; more: boolean }>('GET', `/api/customers/${id}/visits?${new URLSearchParams({ q, offset: String(offset) })}`),
  /** 立即同步全部面板并执行额度 / 到期 */
  syncNow: () => call<{ ops: EnforceOp[] }>('POST', '/api/sync'),
  /** 先删掉客户在各面板上的 client(删不掉的列在 failed 里),再删客户 */
  deleteCustomer: (id: number) => call<{ failed: { line: string; error: string }[] }>('DELETE', `/api/customers/${id}`),
  openLine: (id: number, body: OpenLineInput) => call<OpenedLine>('POST', `/api/customers/${id}/lines`, body),
  lineLinks: (id: number, lineId: number) => call<{ links: string[] }>('GET', `/api/customers/${id}/lines/${lineId}/links`),
  renameLine: (id: number, lineId: number, node_name: string) => call<Line>('PATCH', `/api/customers/${id}/lines/${lineId}`, { node_name }),
  // 线路自己的流量倍率,null = 跟着面板;倍率变了当场执行一次停用 / 恢复(ops)
  setLineRatio: (id: number, lineId: number, traffic_ratio: number | null) => call<Line & { ops: EnforceOp[] }>('PATCH', `/api/customers/${id}/lines/${lineId}`, { traffic_ratio }),
  setLineUncounted: (id: number, lineId: number, uncounted: boolean) => call<Line & { ops: EnforceOp[] }>('PATCH', `/api/customers/${id}/lines/${lineId}`, { uncounted }),
  setLineRules: (id: number, lineId: number, rules: LineRule[]) => call<Line>('PUT', `/api/customers/${id}/lines/${lineId}/rules`, { rules }),
  // 面板上手配的、点名这条线路的规则:列出来、删掉、接管成出口规则(后两个会重启这块面板的 Xray)
  panelRules: (id: number, lineId: number) => call<PanelRule[]>('GET', `/api/customers/${id}/lines/${lineId}/panel-rules`),
  deletePanelRule: (id: number, lineId: number, key: string) => call<{ rule: PanelRule; line: Line }>('DELETE', `/api/customers/${id}/lines/${lineId}/panel-rules/${key}`),
  adoptPanelRule: (id: number, lineId: number, key: string) => call<{ rule: PanelRule; line: Line }>('POST', `/api/customers/${id}/lines/${lineId}/panel-rules/${key}/adopt`),
  // 面板的 geo 库(3x-ui 3.7.0 起有接口;supported = false 是面板太老)
  geoFiles: (panelId: number) => call<{ supported: boolean; files?: GeoFile[] }>('GET', `/api/panels/${panelId}/geodata/files`),
  geoCategories: (panelId: number, file: string) => call<{ supported: boolean; items?: GeoCategory[] }>('GET', `/api/panels/${panelId}/geodata/categories?${new URLSearchParams({ file })}`),
  geoEntries: (panelId: number, file: string, code: string, q: string, offset: number, limit: number) =>
    call<{ supported: boolean; total?: number; items?: GeoEntry[] }>('GET', `/api/panels/${panelId}/geodata/entries?${new URLSearchParams({ file, code, q, offset: String(offset), limit: String(limit) })}`),
  geoValidate: (panelId: number, kind: GeoKind, tokens: string[]) => call<{ supported: boolean; issues: GeoIssue[] }>('POST', `/api/panels/${panelId}/geodata/validate`, { kind, tokens }),
  refreshUpstreams: (id: number) => call<Customer>('POST', `/api/customers/${id}/upstreams/refresh`),
  /** force:面板上删不掉(连不上、已经不在了)也把这里的线路记录删掉 */
  deleteLine: (id: number, lineId: number, force = false) => call('DELETE', `/api/customers/${id}/lines/${lineId}${force ? '?force=1' : ''}`),
  /** 线路原地换出口(UUID 不变);批量:line_ids 或 customer_id */
  changeLineExit: (customerId: number, lineId: number, exit: LineExitTarget) => call<Line>('PUT', `/api/customers/${customerId}/lines/${lineId}/exit`, { exit }),
  batchLineExit: (body: { customer_id?: number; line_ids?: number[]; exit: LineExitTarget }) =>
    call<{ changed: number[]; lines: Line[]; failed: { id: number; line: string; error: string }[] }>('POST', '/api/lines/batch-exit', body),
  /** 批量改出口规则:挑的线路整组换成 rules(空 = 都去掉),每块面板只重启一次 Xray */
  batchLineRules: (body: { customer_id?: number; line_ids?: number[]; rules: LineRule[] }) =>
    call<{ changed: number[]; lines: Line[]; failed: { id: number; line: string; error: string }[] }>('POST', '/api/lines/batch-rules', body),
  /** 换出口 IP:这位客户用到 from 的主出口和出口规则都换成 to */
  swapCustomerExit: (customerId: number, body: { from: LineExitTarget; to: LineExitTarget; line_ids?: number[] }) =>
    call<{ changed: number[]; lines: Line[]; failed: { id: number; line: string; error: string }[] }>('POST', `/api/customers/${customerId}/swap-exit`, body),
  /** 批量删线路:面板上删成了的删记录;force = 面板上删没删成都删记录 */
  deleteLines: (lineIds: number[], force = false) => call<{ deleted: number[]; missing: number[]; failed: { id: number; line: string; error: string }[] }>('POST', '/api/lines/batch-delete', { line_ids: lineIds, force }),
  /** 把面板上已有的客户端归到客户名下(成为直连线路),面板上不改 */
  importClients: (id: number, panelId: number, emails: string[]) => call<ImportResult>('POST', `/api/customers/${id}/lines/import`, { panel_id: panelId, emails }),

  /** 流量统计;id 给了就展开这位客户 / 这块面板名下的各个客户端 */
  traffic: (by: TrafficBy, days: number, id?: number, exclude: number[] = [], customers: number[] = []) =>
    call<TrafficReport>('GET', `/api/traffic?by=${by}&days=${days}${id === undefined ? '' : `&id=${id}`}${exclude.length ? `&exclude=${exclude.join(',')}` : ''}${customers.length ? `&customers=${customers.join(',')}` : ''}`),

  /** xui-hub 自己的版本和能不能更新;refresh 重新问一次 GitHub */
  systemVersion: (refresh = false) => call<UpdateInfo>('GET', `/api/system/version${refresh ? '?refresh=1' : ''}`),
  /** 发起更新到最新版(更新在后台跑,期间服务会重启) */
  systemUpdate: () => call<{ started: boolean }>('POST', '/api/system/update'),

  subTemplates: () => call<{ default: string; templates: SubTemplate[] }>('GET', '/api/sub-templates'),

  settings: () => call<Settings>('GET', '/api/settings'),
  updateSettings: (body: Partial<Settings>) => call<Settings>('PATCH', '/api/settings', body),
  testNotify: () => call<{ results: { channel: string; ok: boolean; error?: string }[] }>('POST', '/api/settings/test'),
  tokens: () => call<ApiToken[]>('GET', '/api/tokens'),
  createToken: (name: string) => call<ApiToken>('POST', '/api/tokens', { name }),
  deleteToken: (id: number) => call('DELETE', `/api/tokens/${id}`),
  oauthGrants: () => call<OAuthGrant[]>('GET', '/api/oauth-grants'),
  /** 撤销一个 MCP 应用的授权,它手里的令牌立即失效 */
  revokeGrant: (id: number) => call('DELETE', `/api/oauth-grants/${id}`),
  /** 下载备份直接用这个地址 */
  backupUrl: '/api/backup',
  /** 上传一份 hub.db 整个换掉;成功后服务会重启 */
  restore: (file: Blob) => call<BackupInfo>('POST', '/api/restore', file),
  remoteBackups: () => call<RemoteBackups>('GET', '/api/backup/remote'),
  remoteBackupNow: () => call<RemoteResult>('POST', '/api/backup/remote'),
  remoteRestore: (key: string) => call<BackupInfo>('POST', '/api/backup/remote/restore', { key }),

  socks: () => call<Socks[]>('GET', '/api/socks'),
  /** SOCKS 列表,顺带按出口 IP 查还没定位的(地球打开时用) */
  socksGeo: () => call<Socks[]>('GET', '/api/socks/geo'),
  createSocks: (body: SocksInput) => call<Socks>('POST', '/api/socks', body),
  updateSocks: (id: number, body: SocksInput) => call<Socks>('PATCH', `/api/socks/${id}`, body),
  deleteSocks: (id: number) => call('DELETE', `/api/socks/${id}`),
  checkSocks: (id: number) => call<Socks>('POST', `/api/socks/${id}/check`),
  renewSocks: (id: number, body: AssetRenewInput) => call<AssetRenewal & { socks: Socks }>('POST', `/api/socks/${id}/renew`, body),
  checkAllSocks: () => call<Socks[]>('POST', '/api/socks-check-all'),
};
