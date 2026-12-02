<script setup lang="ts">
// 「批量改倍率」弹窗:勾几块面板(可按标签一键勾),一起改成同一个流量倍率。
// 填好倍率就预览:这些面板上的客户本期已用会变成多少、谁会因此超额;确认后一个事务改完,再执行一次停用 / 恢复。
import { computed, onUnmounted, ref, watch } from 'vue';
import { api } from '../api';
import { panelIp } from '../customerQuery';
import { fmtBytes } from '../format';
import { locale, t } from '../i18n';
import { toast, toastError } from '../toast';
import type { BatchRatioPreview, Panel } from '../types';

const props = defineProps<{ panels: Panel[]; initial: number[] }>();
const emit = defineEmits<{ done: [] }>();

const sep = computed(() => (locale.value === 'zh' ? '、' : ', '));
const picked = ref(new Set(props.initial));
const chosen = computed(() => props.panels.filter((p) => picked.value.has(p.id)));
function toggle(id: number) {
  const next = new Set(picked.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  picked.value = next;
}
const allPicked = computed(() => props.panels.length > 0 && picked.value.size === props.panels.length);
const pickAll = () => (picked.value = allPicked.value ? new Set() : new Set(props.panels.map((p) => p.id)));
/** 按标签一键勾上(再点一次取消这些) */
const allTags = computed(() => [...new Set(props.panels.flatMap((p) => p.tags ?? []))]);
const tagged = (tag: string) => props.panels.filter((p) => p.tags?.includes(tag));
const tagOn = (tag: string) => tagged(tag).every((p) => picked.value.has(p.id));
function pickTag(tag: string) {
  const next = new Set(picked.value);
  const on = tagOn(tag);
  for (const p of tagged(tag)) on ? next.delete(p.id) : next.add(p.id);
  picked.value = next;
}

// 数字输入框的 v-model 填了数会变成 number,统一当字符串看
const ratioText = ref<string | number>('');
const ratioRaw = computed(() => String(ratioText.value ?? '').trim());
const ratio = computed(() => {
  const n = Number(ratioRaw.value);
  return ratioRaw.value !== '' && Number.isFinite(n) && n >= 0.01 && n <= 100 ? Math.round(n * 100) / 100 : null;
});
/** 倍率真的会变的面板 */
const moving = computed(() => (ratio.value == null ? [] : chosen.value.filter((p) => p.traffic_ratio !== ratio.value)));

// 预览:勾选或倍率变了 300ms 后再算(只算倍率会变的那几块)
const preview = ref<BatchRatioPreview | null>(null);
const previewError = ref('');
let timer: ReturnType<typeof setTimeout> | undefined;
let seq = 0;
watch(
  [moving, ratio],
  () => {
    clearTimeout(timer);
    preview.value = null;
    previewError.value = '';
    if (!moving.value.length || ratio.value == null) return;
    const ids = moving.value.map((p) => p.id);
    const r = ratio.value;
    const my = ++seq;
    timer = setTimeout(async () => {
      try {
        const p = await api.panelsRatioPreview(ids, r);
        if (my === seq) preview.value = p;
      } catch (e) {
        if (my === seq) previewError.value = e instanceof Error ? e.message : String(e);
      }
    }, 300);
  },
  { immediate: true },
);
onUnmounted(() => clearTimeout(timer));
const newlyOver = computed(() => preview.value?.customers.filter((c) => c.over_after && !c.over_before) ?? []);
const quotaText = (q: number) => (q ? fmtBytes(q) : t('customers.unlimited').trim());

const running = ref(false);
async function run() {
  if (!moving.value.length || ratio.value == null || running.value) return;
  if (newlyOver.value.length && !confirm(t('ratioBatch.confirmOver', { n: newlyOver.value.length, names: newlyOver.value.map((c) => c.name).join(sep.value) }))) return;
  running.value = true;
  try {
    const r = await api.batchPanelRatio(
      moving.value.map((p) => p.id),
      ratio.value,
    );
    const off = r.ops.filter((o) => o.ok && o.action === 'disable').length;
    const on = r.ops.filter((o) => o.ok && o.action === 'enable').length;
    const bad = r.ops.filter((o) => !o.ok).length;
    const notes = [off ? t('ratioBatch.disabled', { n: off }) : '', on ? t('ratioBatch.enabled', { n: on }) : '', bad ? t('ratioBatch.opsFailed', { n: bad }) : ''].filter(Boolean).join(sep.value);
    toast(t('ratioBatch.done', { n: r.changed.length, ratio: r.ratio }) + (notes ? `;${notes}` : ''), bad ? 'err' : 'ok');
    emit('done');
  } catch (e) {
    toastError(e);
  } finally {
    running.value = false;
  }
}
</script>

<template>
  <fieldset class="ratio-form" :disabled="running">
    <label class="field">
      {{ t('ratioBatch.to') }}
      <input v-model="ratioText" type="number" min="0.01" max="100" step="0.01" inputmode="decimal" :placeholder="t('ratioBatch.toPlaceholder')" />
    </label>
    <p class="muted small">{{ t('ratioBatch.hint') }}</p>

    <div class="field-block">
      <div class="row head">
        <span class="label">{{ t('ratioBatch.panels', { n: chosen.length, total: panels.length }) }}</span>
        <button type="button" class="link small" @click="pickAll">{{ allPicked ? t('lineExit.none') : t('lineExit.all') }}</button>
      </div>
      <div v-if="allTags.length" class="tags small">
        <span class="muted">{{ t('ratioBatch.byTag') }}</span>
        <button v-for="tag in allTags" :key="tag" type="button" class="tag-btn" :aria-pressed="tagOn(tag)" @click="pickTag(tag)">{{ tag }} <span class="muted">{{ tagged(tag).length }}</span></button>
      </div>
      <ul class="picks">
        <li v-for="p in panels" :key="p.id">
          <label class="row small">
            <input type="checkbox" :checked="picked.has(p.id)" @change="toggle(p.id)" />
            <span class="where">
              <strong>{{ p.name }}</strong>
              <span class="muted mono">{{ panelIp(p) }}</span>
            </span>
            <span class="muted cur">
              <span>{{ t('ratioBatch.lines', { n: p.line_count ?? 0 }) }}</span>
              <span :class="{ moving: ratio != null && picked.has(p.id) && p.traffic_ratio !== ratio }">×{{ p.traffic_ratio }}<template v-if="ratio != null && picked.has(p.id) && p.traffic_ratio !== ratio"> → ×{{ ratio }}</template></span>
            </span>
          </label>
        </li>
      </ul>
    </div>

    <template v-if="ratioRaw && ratio == null">
      <p class="small text-err">{{ t('ratioBatch.badRatio') }}</p>
    </template>
    <template v-else-if="ratio != null && chosen.length && !moving.length">
      <p class="muted small">{{ t('ratioBatch.nothing', { ratio }) }}</p>
    </template>
    <div v-else-if="moving.length" class="notice small">
      <p v-if="previewError" class="text-err">{{ previewError }}</p>
      <p v-else-if="!preview" class="muted">{{ t('ratioBatch.previewing') }}</p>
      <template v-else>
        <p>{{ preview.customers.length ? t('ratioBatch.affects', { p: moving.length, n: preview.customers.length }) : t('ratioBatch.affectsNone', { p: moving.length }) }}</p>
        <ul v-if="preview.customers.length" class="impact">
          <li v-for="c in preview.customers.slice(0, 12)" :key="c.id">
            <span class="who">{{ c.name }}</span>
            <span class="mono">{{ fmtBytes(c.used_before) }} → {{ fmtBytes(c.used_after) }} / {{ quotaText(c.quota_bytes) }}</span>
            <span v-if="c.over_after && !c.over_before" class="badge over">{{ t('panels.ratioOver') }}</span>
            <span v-else-if="c.over_after" class="muted">{{ t('panels.ratioAlreadyOver') }}</span>
          </li>
          <li v-if="preview.customers.length > 12" class="muted">{{ t('panels.ratioMore', { n: preview.customers.length - 12 }) }}</li>
        </ul>
        <p :class="newlyOver.length ? 'text-warn' : 'muted'">{{ newlyOver.length ? t('panels.ratioOverSummary', { n: newlyOver.length, names: newlyOver.map((c) => c.name).join(sep) }) : t('panels.ratioNoneOver') }}</p>
      </template>
    </div>
    <p v-else class="muted small">{{ t('ratioBatch.pickSome') }}</p>

    <div class="row actions">
      <button class="primary" :disabled="!moving.length || ratio == null" @click="run">{{ running ? t('ratioBatch.running') : t('ratioBatch.submit', { n: moving.length, ratio: ratio ?? '' }) }}</button>
    </div>
  </fieldset>
</template>

<style scoped>
.ratio-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
  border: none;
  margin: 0;
  padding: 0;
  min-width: 0;
}
.ratio-form p {
  margin: 0;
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
  max-height: 260px;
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
}
.cur .moving {
  color: var(--accent-strong);
  font-weight: 500;
}
.notice {
  border: 1px solid color-mix(in srgb, var(--caution, #b54708) 40%, var(--rule));
  background: var(--caution-bg, var(--hover));
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.impact {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.impact li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 10px;
}
.impact .who {
  min-width: 5em;
}
.badge.over {
  background: var(--fault-bg);
  color: var(--fault);
}
.actions {
  justify-content: flex-end;
}
</style>
