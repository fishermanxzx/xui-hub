<script setup lang="ts">
// 面板页:默认「机房」,一块面板一间房,房里坐着在上面有线路的客户(点哪位到客户页看他);切到「卡片」是每块面板一张卡片,
// 展开看入站和客户端;添加 / 编辑面板用弹窗。右上角「地球」展开 3D 地球,看各面板在哪。
import { t } from '../i18n';
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { api, ApiError } from '../api';
import Modal from '../components/Modal.vue';
import PanelCard from '../components/PanelCard.vue';
import GlobeBlock from '../components/GlobeBlock.vue';
import RoomList from '../components/RoomList.vue';
import MultiSelect from '../components/MultiSelect.vue';
import { DUE_FILTERS, HEALTH_FILTERS, USE_FILTERS, matchDue, matchPanel, panelHealth, panelUsers, type PanelFilter } from '../assetQuery';
import PanelRatioBatch from '../components/PanelRatioBatch.vue';
import PanelUpgradeBatch from '../components/PanelUpgradeBatch.vue';
import AccessLogPanels from '../components/AccessLogPanels.vue';
import Select, { type SelectOption } from '../components/Select.vue';
import { panelIp } from '../customerQuery';
import { panelRooms } from '../rooms';
import { parseCoords, type GlobePoint } from '../geoRegions';
import { costSummary, dateInputToMs, fmtBytes, fmtCost, msToDateInput } from '../format';
import { toast, toastError } from '../toast';
import type { BatchUpgradeJob, Customer, Panel, PanelInput, UninstallResult } from '../types';

const panels = ref<Panel[]>([]);
const checking = ref(false);
const summary = computed(() => costSummary(panels.value));

/** 展开的卡片,记在浏览器里,刷新后保持 */
const OPEN_KEY = 'xui-hub.openPanels';
const open = ref<Set<number>>(new Set());
try {
  open.value = new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]'));
} catch {
  /* 忽略坏数据 */
}
function toggle(id: number) {
  const next = new Set(open.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  open.value = next;
  try {
    localStorage.setItem(OPEN_KEY, JSON.stringify([...next]));
  } catch {
    /* 存不了就算了 */
  }
}

// ---------- 机房 / 卡片:选的哪种记在浏览器里 ----------
type PanelsView = 'rooms' | 'cards';
const VIEW_KEY = 'xui-hub.panelsView';
const view = ref<PanelsView>('rooms');
try {
  if (localStorage.getItem(VIEW_KEY) === 'cards') view.value = 'cards';
} catch {
  /* 读不了就用机房 */
}
function setView(v: PanelsView) {
  view.value = v;
  try {
    localStorage.setItem(VIEW_KEY, v);
  } catch {
    /* 存不了就算了 */
  }
  if (v === 'rooms') void loadRoomData();
}
const customers = ref<Customer[]>([]);
/** 用量条变黄的百分比,跟设置里的提醒一致 */
const warnPct = ref(80);
let settingsRead = false;
async function loadRoomData() {
  try {
    customers.value = await api.customers();
  } catch (e) {
    toastError(e);
  }
  if (settingsRead) return;
  settingsRead = true;
  try {
    const n = (await api.settings()).notify.quota_warn_pct;
    if (n) warnPct.value = n;
  } catch {
    /* 取不到就按 80 */
  }
}
const rooms = computed(() => panelRooms(customers.value, shownPanels.value));
/** 点房里的人:到客户页弹出他 */
const openCustomer = (id: number) => (location.hash = `#customers/${id}`);

async function load() {
  if (view.value === 'rooms') void loadRoomData();
  try {
    panels.value = await api.panels();
    // 没有面板再带的标签不再选着
    pickedTags.value = pickedTags.value.filter((x) => panels.value.some((p) => p.tags?.includes(x)));
    // 只有一块面板时默认展开
    if (panels.value.length === 1 && !open.value.size) toggle(panels.value[0].id);
  } catch (e) {
    toastError(e);
  }
}

// ---------- 地球:展开时按 IP 查还没定位的面板,点一个点跳到那块面板 ----------
const GLOBE_KEY = 'xui-hub.panelsGlobe';
const showGlobe = ref(false);
try {
  showGlobe.value = localStorage.getItem(GLOBE_KEY) === '1';
} catch {
  /* 读不了就默认收起 */
}
const locating = ref(false);
async function locate() {
  locating.value = true;
  try {
    panels.value = await api.panelsGeo();
  } catch (e) {
    toastError(e);
  } finally {
    locating.value = false;
  }
}
function toggleGlobe() {
  showGlobe.value = !showGlobe.value;
  try {
    localStorage.setItem(GLOBE_KEY, showGlobe.value ? '1' : '0');
  } catch {
    /* 存不了就算了 */
  }
  if (showGlobe.value) void locate();
}
/** 地球上的点(在当前筛选里、定了位的面板)和还没定位的 */
const globePoints = computed<GlobePoint[]>(() =>
  shownPanels.value
    .filter((p) => p.geo_lat != null && p.geo_lng != null)
    .map((p) => ({ id: p.id, name: p.name, lat: p.geo_lat!, lng: p.geo_lng!, city: p.geo_city, country: p.geo_country, down: !!p.check_error, meta: [p.ip, p.check_error ? t('globe.down') : t('globe.clients', { n: p.client_count ?? 0 })].filter(Boolean).join(' · ') })),
);
const unlocated = computed(() => shownPanels.value.filter((p) => p.geo_lat == null).map((p) => ({ id: p.id, name: p.name, reason: p.geo_error })));
const focused = ref<number | null>(null);
let focusTimer: number | undefined;
function focusPanel(id: number) {
  document.getElementById(view.value === 'rooms' ? `room-p${id}` : `panel-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  focused.value = id;
  clearTimeout(focusTimer);
  focusTimer = window.setTimeout(() => (focused.value = null), 2000);
}

async function checkAll() {
  checking.value = true;
  try {
    panels.value = await api.checkPanels();
    const failed = panels.value.filter((p) => p.check_error).length;
    toast(failed ? t('panels.someDown', { n: failed }) : t('panels.allOk'), failed ? 'err' : 'ok');
  } catch (e) {
    toastError(e);
  } finally {
    checking.value = false;
  }
}

// ---------- 新增 / 编辑 ----------
const editing = ref<Panel | null>(null);
const showForm = ref(false);
const saving = ref(false);
const form = ref({ name: '', base_url: '', token: '', cost: '', expire: '', nodeName: '', tags: '', ratio: '1', loc: '', locCity: '' });
/** 表单里填的标签(逗号 / 空格分开) */
const splitTags = (s: string) => [...new Set(s.split(/[,,\s]+/).map((x) => x.trim()).filter(Boolean))];
/** 别的面板用过、这里还没填的标签,点一下加上 */
const tagSuggestions = computed(() => {
  const have = new Set(splitTags(form.value.tags));
  return allTags.value.filter((x) => !have.has(x));
});
function addTag(tag: string) {
  form.value.tags = [...splitTags(form.value.tags), tag].join(', ');
}

// ---------- 按标签筛面板 ----------
/** 所有面板用到的标签(按出现先后) */
const allTags = computed(() => [...new Set(panels.value.flatMap((p) => p.tags ?? []))]);
const pickedTags = ref<string[]>([]);
function toggleTag(tag: string) {
  pickedTags.value = pickedTags.value.includes(tag) ? pickedTags.value.filter((x) => x !== tag) : [...pickedTags.value, tag];
}
// ---------- 搜索 / 按面板 IP 筛 ----------
const panelQ = ref('');
const pickedIps = ref<string[]>([]);
/** IP 的选项:每个面板 IP,带上是哪几块面板(同一个 IP 可能挂了好几块) */
const ipOptions = computed<SelectOption<string>[]>(() => {
  const names = new Map<string, string[]>();
  for (const p of panels.value) {
    const ip = panelIp(p);
    if (ip) names.set(ip, [...(names.get(ip) ?? []), p.name]);
  }
  // 选了但现在没有面板在上面的(面板换了 IP)也留着,能取消
  for (const ip of pickedIps.value) if (!names.has(ip)) names.set(ip, []);
  return [...names]
    .sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
    .map(([ip, list]) => ({ value: ip, label: list.length ? t('panels.ipOption', { ip, names: list.join('、') }) : ip }));
});
const ipLabel = computed(() => (!pickedIps.value.length ? t('panels.allIps') : pickedIps.value.length === 1 ? pickedIps.value[0] : t('panels.ipsPicked', { n: pickedIps.value.length })));
// ---------- 状态 / 到期 / 在用 ----------
const pf = ref<PanelFilter>({ health: '', due: '', use: '' });
/** 选项后面的数是全部面板里符合的块数 */
const countPanels = (pred: (p: Panel) => boolean) => panels.value.filter(pred).length;
const opt = (label: string, n: number) => t('filter.option', { label, n });
const healthOptions = computed<SelectOption<PanelFilter['health']>[]>(() => [
  { value: '', label: t('filter.allHealth') },
  ...HEALTH_FILTERS.map((h) => ({ value: h, label: opt(t(`filter.panelHealth.${h}`), countPanels((p) => panelHealth(p) === h)) })),
]);
const dueOptions = computed<SelectOption<PanelFilter['due']>[]>(() => [
  { value: '', label: t('filter.allDue') },
  ...DUE_FILTERS.map((d) => ({ value: d, label: opt(t(`filter.due.${d}`), countPanels((p) => matchDue(p.expire_at, d))) })),
]);
const useOptions = computed<SelectOption<PanelFilter['use']>[]>(() => [
  { value: '', label: t('filter.allUse') },
  ...USE_FILTERS.map((u) => ({ value: u, label: opt(t(`filter.panelUse.${u}`), countPanels((p) => (u === 'used') === panelUsers(p) > 0)) })),
]);
const filtering = computed(() => !!panelQ.value.trim() || !!pickedIps.value.length || !!pickedTags.value.length || !!pf.value.health || !!pf.value.due || !!pf.value.use);
// ---------- 批量改倍率 ----------
const ratioOpen = ref(false);
async function ratioDone() {
  ratioOpen.value = false;
  await load();
}
// ---------- 批量升级面板 / Xray ----------
const upgradeOpen = ref(false);
const upgradeJob = ref<BatchUpgradeJob | null>(null);
const upgradeRunning = computed(() => upgradeJob.value?.status === 'running');
const upgradeDoneCount = computed(() => (upgradeJob.value?.items ?? []).filter((i) => i.status === 'success' || i.status === 'failed' || i.status === 'skipped').length);
let upgradeTimer: number | undefined;
function stopUpgradePoll() {
  if (upgradeTimer !== undefined) {
    clearInterval(upgradeTimer);
    upgradeTimer = undefined;
  }
}
function syncUpgradeJob(job: BatchUpgradeJob | null) {
  const wasRunning = upgradeJob.value?.status === 'running';
  upgradeJob.value = job;
  if (job?.status === 'running') {
    if (upgradeTimer === undefined) {
      upgradeTimer = window.setInterval(async () => {
        try {
          const { job: latest } = await api.batchUpgradeStatus();
          syncUpgradeJob(latest);
        } catch {
          /* 忽略单次轮询失败 */
        }
      }, 3000);
    }
  } else {
    stopUpgradePoll();
    if (wasRunning && job) void load();
  }
}
async function pollUpgradeOnce() {
  try {
    const { job } = await api.batchUpgradeStatus();
    syncUpgradeJob(job);
  } catch {
    /* 忽略 */
  }
}
// ---------- 访问日志 ----------
const logOpen = ref(false);
function clearFilters() {
  panelQ.value = '';
  pickedIps.value = [];
  pickedTags.value = [];
  pf.value = { health: '', due: '', use: '' };
}
/** 按标签(任一个)、IP(任一个)、状态 / 到期 / 在用、搜索(名称 / IP / 地址 / 节点名)筛出来的面板 */
const shownPanels = computed(() => {
  const q = panelQ.value.trim().toLowerCase();
  const ips = new Set(pickedIps.value);
  return panels.value.filter(
    (p) =>
      (!pickedTags.value.length || p.tags?.some((x) => pickedTags.value.includes(x))) &&
      (!ips.size || ips.has(panelIp(p))) &&
      matchPanel(p, pf.value) &&
      (!q || [p.name, panelIp(p), p.base_url, p.node_name].some((x) => x?.toLowerCase().includes(q))),
  );
});

function openForm(panel: Panel | null) {
  editing.value = panel;
  form.value = { name: panel?.name ?? '', base_url: panel?.base_url ?? '', token: '', cost: panel?.monthly_cost == null ? '' : String(panel.monthly_cost), expire: msToDateInput(panel?.expire_at ?? 0), nodeName: panel?.node_name ?? '', tags: (panel?.tags ?? []).join(', '), ratio: String(panel?.traffic_ratio ?? 1), loc: panel?.geo_manual ? `${panel.geo_lat}, ${panel.geo_lng}` : '', locCity: panel?.geo_manual ? panel.geo_city : '' };
  showForm.value = true;
}

async function submit() {
  // 到期日没动就原样发回(表单里只有日期,重算会把到期时刻改成当天 23:59)
  const was = editing.value;
  const expireAt = was && form.value.expire === msToDateInput(was.expire_at) ? was.expire_at : dateInputToMs(form.value.expire);
  const ratio = form.value.ratio === '' ? 1 : Number(form.value.ratio);
  const body: PanelInput = { name: form.value.name, base_url: form.value.base_url, monthly_cost: form.value.cost === '' ? null : Number(form.value.cost), expire_at: expireAt, node_name: form.value.nodeName.trim(), tags: splitTags(form.value.tags), traffic_ratio: ratio };
  if (form.value.token) body.token = form.value.token;
  // 位置:填了坐标 = 手动;清空了(原来是手动的)= 改回按 IP 自动
  const loc = form.value.loc.trim();
  if (loc) {
    const at = parseCoords(loc);
    if (!at) return toastError(new Error(t('loc.bad')));
    body.location = { ...at, city: form.value.locCity.trim() };
  } else if (was?.geo_manual) body.location = null;
  saving.value = true;
  try {
    // 改倍率:这块面板上的客户本期已用会当场按新倍率重算,先算出谁会超额,确认了再存
    if (was && ratio !== was.traffic_ratio && was.line_count && !(await confirmRatio(was, ratio))) return;
    const saved = editing.value ? await api.updatePanel(editing.value.id, body) : await api.createPanel(body);
    showForm.value = false;
    toast(saved.check_error ? t('panels.savedButDown', { error: saved.check_error }) : t('panels.savedOk'), saved.check_error ? 'err' : 'ok');
    await (showGlobe.value ? locate() : load());
    if (!editing.value && !saved.check_error) toggle(saved.id);
  } catch (e) {
    toastError(e);
  } finally {
    saving.value = false;
  }
}

async function confirmRatio(panel: Panel, ratio: number): Promise<boolean> {
  const p = await api.panelRatioPreview(panel.id, ratio);
  const over = p.customers.filter((c) => c.over_after && !c.over_before);
  const lines = [
    t('panels.ratioConfirm', { name: panel.name, from: p.ratio_before, to: p.ratio, n: p.customers.length }),
    '',
    ...p.customers.slice(0, 12).map((c) => t('panels.ratioRow', { name: c.name, before: fmtBytes(c.used_before), after: fmtBytes(c.used_after), quota: c.quota_bytes ? fmtBytes(c.quota_bytes) : t('customers.unlimited').trim() }) + (c.over_after && !c.over_before ? ` ← ${t('panels.ratioOver')}` : c.over_after ? ` (${t('panels.ratioAlreadyOver')})` : '')),
    ...(p.customers.length > 12 ? [t('panels.ratioMore', { n: p.customers.length - 12 })] : []),
    '',
    over.length ? t('panels.ratioOverSummary', { n: over.length, names: over.map((c) => c.name).join('、') }) : t('panels.ratioNoneOver'),
  ];
  return confirm(lines.join('\n'));
}

/**
 * 卸载面板:从客户名下删掉上面的线路,再从这里移除。连得上先删掉线路在面板上的客户端;连不上只删记录。
 * 连得上却没删完(502)时问一句要不要只删记录
 */
async function remove(panel: Panel) {
  const notes = panel.line_count ? [t('panels.uninstallLines', { n: panel.line_count, c: panel.customer_count }), t('panels.uninstallRemote')] : [t('panels.uninstallNoLines')];
  if (panel.exit_line_count) notes.push(t('panels.deleteExits', { n: panel.exit_line_count }));
  notes.push(t('panels.uninstallKeep'));
  if (!confirm(`${t('panels.uninstallConfirm', { name: panel.name })}\n\n${notes.join('\n\n')}`)) return;
  try {
    let r: UninstallResult;
    try {
      r = await api.uninstallPanel(panel.id);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 502 || e.lost || !confirm(t('panels.uninstallForce', { error: e.message }))) throw e;
      r = await api.uninstallPanel(panel.id, true);
    }
    const text =
      r.remote === 'deleted'
        ? t('panels.uninstalledRemote', { name: r.name, n: r.lines, k: r.clients_deleted })
        : r.remote === 'unreachable'
          ? t('panels.uninstalledUnreachable', { name: r.name, n: r.lines, error: r.error })
          : r.remote === 'skipped'
            ? t('panels.uninstalledSkipped', { name: r.name, n: r.lines })
            : t('panels.uninstalled', { name: r.name });
    toast(text, r.remote === 'unreachable' ? 'err' : 'ok');
  } catch (e) {
    toastError(e);
  }
  await load();
}

let timer: number | undefined;
onMounted(() => {
  void (showGlobe.value ? locate() : load());
  void pollUpgradeOnce();
  timer = window.setInterval(load, 30_000);
});
onUnmounted(() => {
  clearInterval(timer);
  stopUpgradePoll();
});
</script>

<template>
  <header class="page-head">
    <div class="ph-main">
      <h1>{{ t('panels.title') }}</h1>
      <p v-if="panels.length" class="ph-sum">
        <span>{{ t('cost.total', { total: fmtCost(summary.total) }) }}</span>
        <span v-if="summary.unset">{{ t('cost.unset', { n: summary.unset }) }}</span>
        <button v-if="summary.soon" type="button" class="link sum text-warn" :aria-pressed="pf.due === 'soon'" @click="pf.due = pf.due === 'soon' ? '' : 'soon'">{{ t('cost.soon', { n: summary.soon }) }}</button>
        <button v-if="summary.overdue" type="button" class="link sum text-err" :aria-pressed="pf.due === 'overdue'" @click="pf.due = pf.due === 'overdue' ? '' : 'overdue'">{{ t('cost.overdue', { n: summary.overdue }) }}</button>
      </p>
      <details class="about">
        <summary>{{ t('common.about') }}</summary>
        <p>{{ t('panels.intro') }}</p>
      </details>
    </div>
    <div class="ph-actions">
      <span class="seg" role="group" :aria-label="t('rooms.view')">
        <button type="button" :class="{ on: view === 'rooms' }" :aria-pressed="view === 'rooms'" @click="setView('rooms')">{{ t('rooms.viewRooms') }}</button>
        <button type="button" :class="{ on: view === 'cards' }" :aria-pressed="view === 'cards'" @click="setView('cards')">{{ t('rooms.viewCards') }}</button>
      </span>
      <button :aria-pressed="showGlobe" :disabled="!panels.length" @click="toggleGlobe">{{ showGlobe ? t('globe.hide') : t('globe.show') }}</button>
      <button :disabled="!panels.length" :title="t('upgradeBatch.title')" :class="{ on: upgradeRunning }" @click="upgradeOpen = true">{{ upgradeRunning ? t('upgradeBatch.buttonRunning', { done: upgradeDoneCount, total: upgradeJob?.items.length ?? 0 }) : t('upgradeBatch.button') }}</button>
      <button :disabled="!panels.length" :title="t('ratioBatch.title')" @click="ratioOpen = true">{{ t('ratioBatch.button') }}</button>
      <button :disabled="!panels.length" @click="logOpen = true">{{ t('accessLog.title') }}</button>
      <button :disabled="checking || !panels.length" @click="checkAll">{{ checking ? t('panels.checking') : t('panels.checkAll') }}</button>
      <button class="primary" @click="openForm(null)">{{ t('panels.add') }}</button>
    </div>
  </header>

  <div v-if="panels.length" class="asset-filters" role="group" :aria-label="t('filter.group')">
    <label class="search">
      <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.5" /><path d="M10.5 10.5 14 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" /></svg>
      <input v-model="panelQ" type="search" :placeholder="t('panels.searchPlaceholder')" :aria-label="t('panels.search')" />
    </label>
    <MultiSelect
      v-model="pickedIps"
      :options="ipOptions"
      :label="ipLabel"
      :all-label="t('panels.allIps')"
      :aria-label="t('panels.filterIps')"
      searchable
      :search-placeholder="t('panels.searchIp')"
      :class="{ set: pickedIps.length }"
    />
    <Select v-model="pf.health" :options="healthOptions" :aria-label="t('filter.filterHealth')" :class="{ set: pf.health }" />
    <Select v-model="pf.due" :options="dueOptions" :aria-label="t('filter.filterDue')" :class="{ set: pf.due }" />
    <Select v-model="pf.use" :options="useOptions" :aria-label="t('filter.filterUse')" :class="{ set: pf.use }" />
    <span v-if="filtering" class="filter-sum">
      <span class="muted small">{{ t('panels.shown', { n: shownPanels.length, total: panels.length }) }}</span>
      <button type="button" class="link small" @click="clearFilters">{{ t('panels.clearFilters') }}</button>
    </span>
  </div>
  <div v-if="allTags.length" class="tag-filter small" role="group" :aria-label="t('panels.filterTags')">
    <span class="muted">{{ t('panels.filterTags') }}</span>
    <button type="button" class="tag-btn" :aria-pressed="!pickedTags.length" @click="pickedTags = []">{{ t('panels.allTags') }}</button>
    <button v-for="tag in allTags" :key="tag" type="button" class="tag-btn" :aria-pressed="pickedTags.includes(tag)" @click="toggleTag(tag)">
      {{ tag }} <span class="muted">{{ panels.filter((p) => p.tags?.includes(tag)).length }}</span>
    </button>
  </div>

  <GlobeBlock v-if="showGlobe && panels.length" :points="globePoints" :unlocated="unlocated" :locating="locating" summary-key="globe.summary" source-key="globe.source" label-key="globe.aria" @pick="focusPanel" />

  <template v-if="view === 'rooms' && shownPanels.length">
    <p class="muted small rooms-hint">{{ t('rooms.hintPanels') }}</p>
    <RoomList :rooms="rooms" :warn-pct="warnPct" @open="openCustomer" />
  </template>
  <div v-else-if="view === 'cards'" class="cards">
    <div v-for="p in shownPanels" :id="`panel-${p.id}`" :key="p.id" class="card-wrap" :class="{ focused: focused === p.id }">
      <PanelCard :panel="p" :open="open.has(p.id)" :picked-tags="pickedTags" @toggle="toggle(p.id)" @edit="openForm(p)" @remove="remove(p)" @changed="load" @tag="toggleTag" />
    </div>
  </div>
  <div v-if="!panels.length" class="empty sheet">{{ t('panels.empty') }}</div>
  <div v-else-if="!shownPanels.length" class="empty sheet">{{ t('filter.noMatch') }}</div>

  <Modal v-if="upgradeOpen" :title="t('upgradeBatch.title')" @close="upgradeOpen = false">
    <PanelUpgradeBatch :panels="panels" :initial="filtering ? shownPanels.map((p) => p.id) : []" @job="syncUpgradeJob" @done="load" />
  </Modal>

  <Modal v-if="ratioOpen" :title="t('ratioBatch.title')" @close="ratioOpen = false">
    <!-- 有筛选时默认勾上筛出来的面板 -->
    <PanelRatioBatch :panels="panels" :initial="filtering ? shownPanels.map((p) => p.id) : []" @done="ratioDone" />
  </Modal>

  <Modal v-if="logOpen" :title="t('accessLog.title')" @close="logOpen = false">
    <AccessLogPanels :panels="panels" @panels="panels = $event" />
  </Modal>

  <Modal v-if="showForm" :title="editing ? t('panels.editTitle', { name: editing.name }) : t('panels.add')" @close="showForm = false">
    <form id="panel-form" class="form" @submit.prevent="submit">
      <label class="field">{{ t('panels.name') }}<input v-model="form.name" required :placeholder="t('panels.namePlaceholder')" /></label>
      <label class="field">{{ t('panels.baseUrl') }}<input v-model="form.base_url" required placeholder="https://1.2.3.4:2053/path" /></label>
      <label class="field">
        {{ t('panels.token') }}{{ editing ? t('panels.keepBlank') : '' }}
        <input v-model="form.token" type="password" autocomplete="off" :required="!editing" />
      </label>
      <label class="field">{{ t('panels.nodeName') }}<input v-model="form.nodeName" maxlength="64" :placeholder="t('panels.nodeNamePlaceholder')" /></label>
      <p class="muted small hint node-hint">{{ t('panels.nodeNameHint') }}</p>
      <label class="field">{{ t('panels.tags') }}<input v-model="form.tags" :placeholder="t('panels.tagsPlaceholder')" /></label>
      <p class="muted small hint node-hint">
        {{ t('panels.tagsHint') }}
        <template v-if="tagSuggestions.length">
          <br />{{ t('panels.tagsUsed') }}
          <button v-for="tag in tagSuggestions" :key="tag" type="button" class="tag-btn" @click="addTag(tag)">+ {{ tag }}</button>
        </template>
      </p>
      <div class="two">
        <label class="field">{{ t('cost.field') }}<input v-model="form.cost" type="number" min="0" step="0.01" /></label>
        <label class="field">{{ t('cost.expireField') }}<input v-model="form.expire" type="date" /></label>
      </div>
      <div class="two">
        <label class="field">{{ t('loc.field') }}<input v-model="form.loc" :placeholder="t('loc.placeholder')" inputmode="decimal" /></label>
        <label class="field">{{ t('loc.city') }}<input v-model="form.locCity" maxlength="40" :placeholder="t('loc.cityPlaceholder')" /></label>
      </div>
      <p class="muted small hint node-hint">
        {{ t('loc.hint') }}
        <template v-if="editing && !editing.geo_manual && editing.geo_lat != null"><br />{{ t('loc.now', { place: `${editing.geo_city || editing.geo_country || ''} (${editing.geo_lat}, ${editing.geo_lng})`.trim() }) }}</template>
      </p>
      <label class="field">{{ t('panels.trafficRatio') }}<input v-model="form.ratio" type="number" min="0.01" max="100" step="0.01" :title="t('panels.ratioHint')" /></label>
      <p class="muted small hint node-hint">{{ t('panels.ratioHint') }}</p>
      <p class="muted small hint">{{ t('panels.hint') }} {{ t('cost.hint') }}</p>
    </form>
    <template #footer>
      <span class="spacer" />
      <button @click="showForm = false">{{ t('common.cancel') }}</button>
      <button class="primary" form="panel-form" :disabled="saving">{{ saving ? t('panels.savingCheck') : t('common.save') }}</button>
    </template>
  </Modal>
</template>

<style scoped>
.rooms-hint {
  margin: 0 0 10px;
  max-width: 80ch;
}
.cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.card-wrap {
  border-radius: 10px;
  transition: box-shadow 0.3s;
}
.card-wrap.focused {
  box-shadow: 0 0 0 2px var(--accent);
}
.form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.hint {
  margin: 0;
}
.node-hint {
  margin-top: -6px;
}
.tag-filter {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 12px;
}
.tag-btn {
  padding: 1px 9px;
  border-radius: 5px;
  font-size: 12px;
  font-weight: 400;
  line-height: 20px;
  border-color: transparent;
  background: transparent;
  color: var(--ink-soft);
}
.tag-btn[aria-pressed='true'] {
  background: var(--accent-soft);
  color: var(--accent-strong);
  font-weight: 500;
}
.node-hint .tag-btn {
  margin: 4px 4px 0 0;
}
.two {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
</style>
