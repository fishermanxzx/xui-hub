<script setup lang="ts">
// 「批量升级面板」弹窗:支持批量升级 3x-ui 面板版本和批量切换 Xray 内核版本。
// 调度在后端滚动执行:关掉弹窗或刷新页面不影响进度,再次打开自动续看。
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { api } from '../api';
import Select, { type SelectOption } from './Select.vue';
import { panelIp } from '../customerQuery';
import { locale, t } from '../i18n';
import { toast, toastError } from '../toast';
import type { BatchPanelVersionItem, BatchUpgradeItemStatus, BatchUpgradeJob, BatchUpgradeKind, Panel } from '../types';

const props = defineProps<{ panels: Panel[]; initial: number[] }>();
const emit = defineEmits<{ done: []; job: [job: BatchUpgradeJob | null] }>();

const sep = computed(() => (locale.value === 'zh' ? '、' : ', '));
const mode = ref<BatchUpgradeKind>('panel');
const inspecting = ref(false);
const versions = ref<Map<number, BatchPanelVersionItem>>(new Map());
const xrayVersions = ref<string[]>([]);
const targetXray = ref('');

/** 当前 / 最近一次后端任务 */
const job = ref<BatchUpgradeJob | null>(null);
/** true = 展示进度/结果视图;false = 展示选择配置视图 */
const showingJob = ref(false);
const submitting = ref(false);
const cancelling = ref(false);

const picked = ref<Set<number>>(new Set());
const panelMap = computed(() => new Map(props.panels.map((p) => [p.id, p])));
const infoOf = (id: number) => versions.value.get(id);
const onlinePanels = computed(() => props.panels.filter((p) => {
  const info = infoOf(p.id);
  return info ? !info.error : !p.check_error;
}));
const isDisabled = (p: Panel) => {
  const info = infoOf(p.id);
  return info ? !!info.error : false;
};
const cleanVer = (v: string) => v.replace(/^v/i, '');

const xrayOptions = computed<SelectOption<string>[]>(() =>
  xrayVersions.value.map((v) => ({ value: v, label: v })),
);

function toggle(id: number) {
  const next = new Set(picked.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  picked.value = next;
}

const chosen = computed(() => props.panels.filter((p) => picked.value.has(p.id) && !isDisabled(p)));
const allPicked = computed(() => onlinePanels.value.length > 0 && onlinePanels.value.every((p) => picked.value.has(p.id)));
function pickAll() {
  picked.value = allPicked.value ? new Set() : new Set(onlinePanels.value.map((p) => p.id));
}

/** 只勾可升级(3x-ui 模式)或版本不同(Xray 模式)的在线面板 */
function pickRecommended(limitTo?: Set<number>) {
  const next = new Set<number>();
  const targetClean = cleanVer(targetXray.value);
  for (const p of props.panels) {
    if (limitTo && limitTo.size && !limitTo.has(p.id)) continue;
    const info = infoOf(p.id);
    if (!info || info.error) continue;
    if (mode.value === 'panel') {
      if (info.panel?.update_available) next.add(p.id);
    } else if (targetClean) {
      if (info.xray && cleanVer(info.xray.current) !== targetClean) next.add(p.id);
    }
  }
  picked.value = next;
}

const allTags = computed(() => [...new Set(props.panels.flatMap((p) => p.tags ?? []))]);
const taggedOnline = (tag: string) => onlinePanels.value.filter((p) => p.tags?.includes(tag));
const tagOn = (tag: string) => {
  const list = taggedOnline(tag);
  return list.length > 0 && list.every((p) => picked.value.has(p.id));
};
function pickTag(tag: string) {
  const next = new Set(picked.value);
  const on = tagOn(tag);
  for (const p of taggedOnline(tag)) on ? next.delete(p.id) : next.add(p.id);
  picked.value = next;
}

async function inspect(autoPick = true) {
  inspecting.value = true;
  try {
    const res = await api.panelsVersions();
    versions.value = new Map(res.items.map((item) => [item.panel_id, item]));
    xrayVersions.value = res.xray_versions;
    if (!targetXray.value || !res.xray_versions.includes(targetXray.value)) {
      targetXray.value = res.xray_versions[0] ?? '';
    }
    if (autoPick) pickRecommended(props.initial.length ? new Set(props.initial) : undefined);
  } catch (e) {
    toastError(e);
  } finally {
    inspecting.value = false;
  }
}

watch(mode, () => {
  if (versions.value.size) pickRecommended(props.initial.length ? new Set(props.initial) : undefined);
});
watch(targetXray, () => {
  if (mode.value === 'xray' && versions.value.size) pickRecommended(props.initial.length ? new Set(props.initial) : undefined);
});

// ---------- 后台任务状态轮询 ----------
let pollTimer: ReturnType<typeof setInterval> | undefined;
function stopPoll() {
  if (pollTimer !== undefined) {
    clearInterval(pollTimer);
    pollTimer = undefined;
  }
}
function startPoll() {
  stopPoll();
  pollTimer = setInterval(async () => {
    try {
      const { job: latest } = await api.batchUpgradeStatus();
      const wasRunning = job.value?.status === 'running';
      job.value = latest;
      emit('job', latest);
      if (!latest || latest.status !== 'running') {
        stopPoll();
        if (wasRunning && latest) emit('done');
      }
    } catch {
      /* 单次轮询失败忽略,下一次继续 */
    }
  }, 2000);
}

onMounted(async () => {
  try {
    const { job: latest } = await api.batchUpgradeStatus();
    job.value = latest;
    emit('job', latest);
    if (latest?.status === 'running') {
      showingJob.value = true;
      startPoll();
      return;
    }
  } catch {
    /* 拉不到任务状态不影响盘点 */
  }
  await inspect(true);
});
onUnmounted(stopPoll);

const canSubmit = computed(() => {
  if (inspecting.value || submitting.value || !chosen.value.length) return false;
  if (mode.value === 'xray' && !targetXray.value) return false;
  return true;
});

async function submit() {
  if (!canSubmit.value) return;
  const n = chosen.value.length;
  const msg = mode.value === 'panel' ? t('upgradeBatch.confirmPanel', { n }) : t('upgradeBatch.confirmXray', { n, v: targetXray.value });
  if (!confirm(msg)) return;
  submitting.value = true;
  try {
    const res = await api.startBatchUpgrade({
      kind: mode.value,
      panel_ids: chosen.value.map((p) => p.id),
      ...(mode.value === 'xray' ? { version: targetXray.value } : {}),
    });
    job.value = res.job;
    emit('job', res.job);
    showingJob.value = true;
    startPoll();
  } catch (e) {
    toastError(e);
  } finally {
    submitting.value = false;
  }
}

async function cancelRest() {
  if (!job.value || job.value.status !== 'running' || cancelling.value) return;
  if (!confirm(t('upgradeBatch.confirmCancel'))) return;
  cancelling.value = true;
  try {
    const res = await api.cancelBatchUpgrade(job.value.id);
    job.value = res.job;
    emit('job', res.job);
    toast(t('upgradeBatch.cancelled'));
  } catch (e) {
    toastError(e);
  } finally {
    cancelling.value = false;
  }
}

async function openConfig() {
  showingJob.value = false;
  await inspect(true);
}

const jobStats = computed(() => {
  const items = job.value?.items ?? [];
  let ok = 0;
  let failed = 0;
  let skipped = 0;
  for (const i of items) {
    if (i.status === 'success') ok++;
    else if (i.status === 'failed') failed++;
    else if (i.status === 'skipped') skipped++;
  }
  const done = ok + failed + skipped;
  return { total: items.length, done, ok, failed, skipped };
});

const jobDoneText = computed(() =>
  [
    jobStats.value.ok ? t('upgradeBatch.countOk', { n: jobStats.value.ok }) : '',
    jobStats.value.failed ? t('upgradeBatch.countFailed', { n: jobStats.value.failed }) : '',
    jobStats.value.skipped ? t('upgradeBatch.countSkipped', { n: jobStats.value.skipped }) : '',
  ]
    .filter(Boolean)
    .join(sep.value),
);

const hasPending = computed(() => job.value?.items.some((i) => i.status === 'pending') ?? false);

function statusLabel(s: BatchUpgradeItemStatus): string {
  switch (s) {
    case 'pending': return t('upgradeBatch.statusPending');
    case 'running': return t('upgradeBatch.statusRunning');
    case 'restarting': return t('upgradeBatch.statusRestarting');
    case 'success': return t('upgradeBatch.statusSuccess');
    case 'failed': return t('upgradeBatch.statusFailed');
    case 'skipped': return t('upgradeBatch.statusSkipped');
  }
}
</script>

<template>
  <!-- 进度 / 结果视图 -->
  <div v-if="showingJob && job" class="upgrade-box">
    <div class="row head">
      <strong>{{ job.kind === 'panel' ? t('upgradeBatch.jobPanelTitle') : t('upgradeBatch.jobXrayTitle', { v: job.target_version }) }}</strong>
      <span class="muted small">
        {{ t('upgradeBatch.progress', { done: jobStats.done, total: jobStats.total }) }}
        <template v-if="job.cancelled"> · {{ t('upgradeBatch.jobCancelledTag') }}</template>
      </span>
    </div>

    <div class="bar-track" aria-hidden="true">
      <div class="bar-fill" :class="{ err: jobStats.failed > 0 && job.status === 'done' }" :style="{ width: `${jobStats.total ? Math.round((jobStats.done / jobStats.total) * 100) : 0}%` }" />
    </div>

    <p v-if="job.status === 'running'" class="muted small">{{ t('upgradeBatch.jobRunningHint', { c: job.concurrency }) }}</p>
    <p v-else class="small" :class="jobStats.failed ? 'text-warn' : 'text-ok'">{{ t('upgradeBatch.jobDoneSummary', { summary: jobDoneText }) }}</p>

    <ul class="picks job-list">
      <li v-for="item in job.items" :key="item.panel_id" class="job-row small">
        <span class="where">
          <strong>{{ item.panel_name }}</strong>
          <span v-if="panelMap.get(item.panel_id)" class="muted mono">{{ panelIp(panelMap.get(item.panel_id)!) }}</span>
          <span v-if="item.error" class="err-line" :class="item.status === 'failed' ? 'text-err' : 'muted'">{{ item.error }}</span>
        </span>
        <span class="job-right">
          <span v-if="item.before_version || item.after_version" class="mono muted">
            {{ item.before_version || '—' }}<template v-if="item.after_version && item.after_version !== item.before_version"> → {{ item.after_version }}</template>
          </span>
          <span class="badge" :class="`st-${item.status}`">{{ statusLabel(item.status) }}</span>
        </span>
      </li>
    </ul>

    <div class="row actions">
      <button v-if="job.status === 'running' && hasPending && !job.cancelled" type="button" :disabled="cancelling" @click="cancelRest">{{ t('upgradeBatch.cancelRest') }}</button>
      <button v-if="job.status === 'done'" type="button" class="primary" @click="openConfig">{{ t('upgradeBatch.startNew') }}</button>
    </div>
  </div>

  <!-- 配置 / 选择视图 -->
  <fieldset v-else class="upgrade-box" :disabled="submitting">
    <div class="row head">
      <span class="seg" role="group">
        <button type="button" :class="{ on: mode === 'panel' }" :aria-pressed="mode === 'panel'" @click="mode = 'panel'">{{ t('upgradeBatch.modePanel') }}</button>
        <button type="button" :class="{ on: mode === 'xray' }" :aria-pressed="mode === 'xray'" @click="mode = 'xray'">{{ t('upgradeBatch.modeXray') }}</button>
      </span>
      <span class="row gap-sm">
        <button v-if="job" type="button" class="link small" @click="showingJob = true">{{ t('upgradeBatch.viewLastJob') }}</button>
        <button type="button" class="link small" :disabled="inspecting" @click="inspect(false)">{{ t('upgradeBatch.recheck') }}</button>
      </span>
    </div>

    <p class="muted small">{{ mode === 'panel' ? t('upgradeBatch.hintPanel') : t('upgradeBatch.hintXray') }}</p>

    <div v-if="mode === 'xray'" class="field-block">
      <span class="label">{{ t('upgradeBatch.targetXray') }}</span>
      <Select v-if="xrayOptions.length" v-model="targetXray" :options="xrayOptions" :aria-label="t('upgradeBatch.targetXray')" />
      <p v-else-if="!inspecting" class="small text-warn">{{ t('upgradeBatch.noXrayVersions') }}</p>
    </div>

    <div class="field-block">
      <div class="row head">
        <span class="label">{{ t('upgradeBatch.panels', { n: chosen.length, total: panels.length }) }}</span>
        <span class="row gap-sm">
          <button type="button" class="link small" :disabled="inspecting" @click="pickRecommended()">{{ mode === 'panel' ? t('upgradeBatch.pickUpdatable') : t('upgradeBatch.pickDiff') }}</button>
          <button type="button" class="link small" :disabled="inspecting" @click="pickAll">{{ allPicked ? t('lineExit.none') : t('lineExit.all') }}</button>
        </span>
      </div>
      <div v-if="allTags.length" class="tags small">
        <span class="muted">{{ t('upgradeBatch.byTag') }}</span>
        <button v-for="tag in allTags" :key="tag" type="button" class="tag-btn" :aria-pressed="tagOn(tag)" @click="pickTag(tag)">{{ tag }} <span class="muted">{{ taggedOnline(tag).length }}</span></button>
      </div>

      <p v-if="inspecting && !versions.size" class="muted small pad">{{ t('upgradeBatch.inspecting') }}</p>
      <ul v-else class="picks">
        <li v-for="p in panels" :key="p.id">
          <label class="row small" :class="{ disabled: isDisabled(p) }">
            <input type="checkbox" :checked="picked.has(p.id) && !isDisabled(p)" :disabled="isDisabled(p) || inspecting" @change="toggle(p.id)" />
            <span class="where">
              <strong>{{ p.name }}</strong>
              <span class="muted mono">{{ panelIp(p) }}</span>
            </span>
            <span class="cur">
              <template v-if="inspecting">
                <span class="muted">…</span>
              </template>
              <template v-else-if="infoOf(p.id)?.error">
                <span class="text-err" :title="infoOf(p.id)?.error">{{ t('upgradeBatch.down') }}</span>
              </template>
              <template v-else-if="mode === 'panel'">
                <span class="mono">{{ infoOf(p.id)?.panel?.current || p.panel_version || '—' }}</span>
                <span v-if="infoOf(p.id)?.panel?.update_available" class="moving">{{ t('upgradeBatch.updateAvailable', { v: infoOf(p.id)?.panel?.latest ?? '' }) }}</span>
                <span v-else-if="infoOf(p.id)?.panel?.latest" class="muted">{{ t('upgradeBatch.upToDate') }}</span>
                <span v-else class="muted">{{ t('upgradeBatch.updateUnknown') }}</span>
              </template>
              <template v-else>
                <span class="mono" :class="{ moving: targetXray && cleanVer(infoOf(p.id)?.xray?.current || '') !== cleanVer(targetXray) }">
                  {{ infoOf(p.id)?.xray?.current || p.xray_version || '—' }}<template v-if="targetXray && cleanVer(infoOf(p.id)?.xray?.current || '') !== cleanVer(targetXray)"> → {{ targetXray }}</template>
                </span>
                <span v-if="targetXray && cleanVer(infoOf(p.id)?.xray?.current || '') === cleanVer(targetXray)" class="muted">{{ t('upgradeBatch.alreadyTarget') }}</span>
              </template>
            </span>
          </label>
        </li>
      </ul>
    </div>

    <div class="row actions">
      <button type="button" class="primary" :disabled="!canSubmit" @click="submit">
        {{ submitting ? t('upgradeBatch.submitting') : mode === 'panel' ? t('upgradeBatch.submitPanel', { n: chosen.length }) : t('upgradeBatch.submitXray', { n: chosen.length, v: targetXray || '' }) }}
      </button>
    </div>
  </fieldset>
</template>

<style scoped>
.upgrade-box {
  display: flex;
  flex-direction: column;
  gap: 12px;
  border: none;
  margin: 0;
  padding: 0;
  min-width: 0;
}
.upgrade-box p {
  margin: 0;
}
.pad {
  padding: 12px 0;
}
.field-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.field-block .label {
  font-size: 12px;
  color: var(--ink-soft);
}
.head {
  justify-content: space-between;
  gap: 8px;
}
.gap-sm {
  gap: 10px;
}
.tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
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
.picks {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 280px;
  overflow-y: auto;
  border: 1px solid var(--rule);
  border-radius: 8px;
}
.picks li + li {
  border-top: 1px solid var(--rule-soft);
}
.picks label {
  gap: 10px;
  padding: 8px 10px;
  cursor: pointer;
  flex-wrap: nowrap;
}
.picks label.disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.where {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
  overflow-wrap: anywhere;
}
.mono {
  font-family: var(--mono, ui-monospace, monospace);
  font-size: 12px;
}
.cur {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  text-align: right;
  font-size: 12px;
}
.moving {
  color: var(--accent-strong);
  font-weight: 500;
}
.bar-track {
  height: 6px;
  border-radius: 99px;
  background: var(--rule-soft);
  overflow: hidden;
}
.bar-fill {
  height: 100%;
  background: var(--accent);
  transition: width 0.25s ease;
}
.bar-fill.err {
  background: var(--caution, #b54708);
}
.job-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 10px;
}
.job-right {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
}
.err-line {
  font-size: 12px;
  margin-top: 2px;
}
.st-pending {
  background: var(--hover);
  color: var(--ink-soft);
}
.st-running,
.st-restarting {
  background: var(--accent-soft);
  color: var(--accent-strong);
}
.st-success {
  background: color-mix(in srgb, var(--ok, #16a34a) 16%, transparent);
  color: var(--ok, #16a34a);
}
.st-failed {
  background: var(--fault-bg);
  color: var(--fault);
}
.st-skipped {
  background: var(--hover);
  color: var(--ink-soft);
}
.actions {
  justify-content: flex-end;
  gap: 8px;
}
</style>
