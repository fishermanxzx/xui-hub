<script setup lang="ts">
// 「访问日志」弹窗:每块面板的 Xray 现在记不记访问日志(跟着 3x-ui 走),可以在这里开 / 关。开关要重启这块面板的 Xray。
import { ref } from 'vue';
import { api } from '../api';
import { panelIp } from '../customerQuery';
import { t } from '../i18n';
import { toast, toastError } from '../toast';
import type { Panel } from '../types';

defineProps<{ panels: Panel[] }>();
const emit = defineEmits<{ changed: [panel: Panel] }>();

/** 正在改的面板(可以几块同时改) */
const busy = ref(new Set<number>());
async function flip(p: Panel) {
  const on = !p.access_log;
  if (!confirm(t(on ? 'accessLog.confirmOn' : 'accessLog.confirmOff', { name: p.name }))) return;
  busy.value = new Set(busy.value).add(p.id);
  try {
    emit('changed', await api.setAccessLog(p.id, on));
    toast(t(on ? 'accessLog.doneOn' : 'accessLog.doneOff', { name: p.name }));
  } catch (e) {
    toastError(e);
  } finally {
    const next = new Set(busy.value);
    next.delete(p.id);
    busy.value = next;
  }
}
</script>

<template>
  <div class="logs">
    <p class="muted small">{{ t('accessLog.hint') }} {{ t('accessLog.oldPanel') }}</p>
    <ul>
      <li v-for="p in panels" :key="p.id" class="small">
        <span class="where">
          <strong>{{ p.name }}</strong>
          <span class="muted mono">{{ panelIp(p) }}</span>
        </span>
        <span :class="p.access_log ? 'text-ok' : 'muted'">{{ t(p.access_log == null ? 'accessLog.unknown' : p.access_log ? 'accessLog.on' : 'accessLog.off') }}</span>
        <button type="button" :disabled="busy.has(p.id)" @click="flip(p)">{{ t(busy.has(p.id) ? 'accessLog.working' : p.access_log ? 'accessLog.turnOff' : 'accessLog.turnOn') }}</button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.logs {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.logs p {
  margin: 0;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
  border: 1px solid var(--rule);
  border-radius: 8px;
}
li {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 10px;
}
li + li {
  border-top: 1px solid var(--rule-soft);
}
.where {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.mono {
  font-family: var(--mono, ui-monospace, monospace);
  font-size: 12px;
}
li > span:not(.where),
li > button {
  flex: none;
}
</style>
