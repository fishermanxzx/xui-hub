<script setup lang="ts">
// 「访问记录」弹窗:一位客户最近访问了哪些网站。面板开了访问日志才有,没开的列出来提醒。
import { computed, onUnmounted, ref, watch } from 'vue';
import { api } from '../api';
import { fmtDateTime } from '../format';
import { locale, t } from '../i18n';
import { toastError } from '../toast';
import type { Customer, Panel, Visit } from '../types';

const props = defineProps<{ customer: Customer; panels: Panel[] }>();

const q = ref('');
const rows = ref<Visit[]>([]);
const days = ref(0);
const more = ref(false);
const loading = ref(false);
/** 第几次读:搜索词变了,先发后到的结果不要 */
let turn = 0;
async function load(append = false) {
  const mine = ++turn;
  loading.value = true;
  try {
    const r = await api.visits(props.customer.id, q.value.trim(), append ? rows.value.length : 0);
    if (mine !== turn) return;
    rows.value = append ? [...rows.value, ...r.rows] : r.rows;
    days.value = r.days;
    more.value = r.more;
  } catch (e) {
    if (mine === turn) toastError(e);
  } finally {
    if (mine === turn) loading.value = false;
  }
}
void load();
let timer: number | undefined;
watch(q, () => {
  clearTimeout(timer);
  timer = window.setTimeout(load, 250);
});
onUnmounted(() => clearTimeout(timer));

/** 他有线路、但没开访问日志的面板 */
const offPanels = computed(() => {
  const mine = new Set(props.customer.lines.map((l) => l.panel_id));
  return props.panels.filter((p) => mine.has(p.id) && !p.access_log).map((p) => p.name);
});
</script>

<template>
  <div class="visits">
    <p v-if="offPanels.length" class="notice small">{{ t('visits.off', { names: offPanels.join(locale === 'zh' ? '、' : ', ') }) }}</p>
    <input v-model="q" type="search" :placeholder="t('visits.search')" :aria-label="t('visits.search')" />
    <div v-if="rows.length" class="table-wrap">
      <table>
        <thead>
          <tr><th>{{ t('visits.host') }}</th><th>{{ t('visits.last') }}</th><th>{{ t('visits.hits') }}</th></tr>
        </thead>
        <tbody>
          <tr v-for="v in rows" :key="`${v.last_at}-${v.panel_id}-${v.host}`">
            <td class="small host">{{ v.host }}<br /><span class="muted">{{ v.panel_name }}</span></td>
            <td class="small when">{{ fmtDateTime(v.last_at) }}</td>
            <td class="small">{{ v.hits }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else-if="!loading" class="muted small">{{ t(q.trim() ? 'visits.noMatch' : 'visits.none') }}</p>
    <button v-if="more" type="button" class="more" :disabled="loading" @click="load(true)">{{ t('visits.more') }}</button>
    <p v-if="days" class="muted small">{{ t('visits.hint', { n: days }) }}</p>
  </div>
</template>

<style scoped>
.visits {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.visits p {
  margin: 0;
}
.notice {
  border: 1px solid color-mix(in srgb, var(--caution, #b54708) 40%, var(--rule));
  background: var(--caution-bg, var(--hover));
  border-radius: 8px;
  padding: 10px 12px;
}
.host {
  overflow-wrap: anywhere;
}
.when {
  white-space: nowrap;
}
.more {
  align-self: center;
}
</style>
