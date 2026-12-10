<script setup lang="ts">
// 「分流规则」弹窗:给一位客户的订阅单独加分组和规则(这些网站 → 走哪条线路 / 哪个分组 / 直连 / 拦截)。
// 只进他的 Clash 和 sing-box 订阅,排在模板规则前面;客户更新订阅就生效,不用自己在客户端里配。
import { computed, onMounted, ref } from 'vue';
import { api } from '../api';
import { t } from '../i18n';
import MultiSelect from './MultiSelect.vue';
import Select, { type SelectOption } from './Select.vue';
import { toast, toastError } from '../toast';
import type { SitePreset } from '../sitePresets';
import type { Customer, Line, SubGroupType, SubTarget } from '../types';

const props = defineProps<{ customer: Customer }>();
const emit = defineEmits<{ done: [] }>();

const MAX_GROUPS = 10;
const MAX_RULES = 30;

/** key:分组在这个弹窗里的编号。规则按它指向分组,改分组名时规则跟着走 */
interface GroupRow {
  key: number;
  name: string;
  type: SubGroupType;
  lines: number[];
  exclusive: boolean;
}
interface RuleRow {
  match: string;
  /** proxy / direct / reject / line:线路 id / group:分组编号 */
  to: string;
}

let nextKey = 1;
const groups = ref<GroupRow[]>(props.customer.sub_rules.groups.map((g) => ({ key: nextKey++, name: g.name, type: g.type, lines: [...g.lines], exclusive: !!g.exclusive })));
const rules = ref<RuleRow[]>(
  props.customer.sub_rules.rules.map((r) => ({
    match: r.match.join('\n'),
    to: r.to.kind === 'line' ? `line:${r.to.line_id}` : r.to.kind === 'group' ? `group:${groups.value.find((g) => g.name === (r.to as { name: string }).name)?.key ?? 0}` : r.to.kind,
  })),
);

/** 线路在订阅里的样子:面板名「节点名」 */
const lineLabel = (l: Line) => {
  const node = l.node_name || l.panel_node_name;
  return node ? `${l.panel_name}「${node}」` : l.panel_name;
};
const lineById = computed(() => new Map(props.customer.lines.map((l) => [l.id, l])));
/** 线路删了,规则里还留着它 */
const goneLabel = (id: number) => t('subRules.goneLine', { id });

const lineOptions = computed<SelectOption<number>[]>(() => {
  const mine = props.customer.lines.map((l) => ({ value: l.id, label: lineLabel(l) }));
  const gone = [...new Set(groups.value.flatMap((g) => g.lines))].filter((id) => !lineById.value.has(id)).map((id) => ({ value: id, label: goneLabel(id) }));
  return [...mine, ...gone];
});
const pickedLines = (g: GroupRow) => (g.lines.length ? g.lines.map((id) => (lineById.value.has(id) ? lineLabel(lineById.value.get(id)!) : goneLabel(id))).join(' · ') : t('subRules.pickLines'));

const groupTypes = computed<SelectOption<SubGroupType>[]>(() => [
  { value: 'select', label: t('subRules.typeSelect') },
  { value: 'url-test', label: t('subRules.typeUrlTest') },
  { value: 'fallback', label: t('subRules.typeFallback') },
]);

const targets = computed<SelectOption<string>[]>(() => {
  const gone = [...new Set(rules.value.map((r) => r.to))].filter((v) => v.startsWith('line:') && !lineById.value.has(Number(v.slice(5))));
  return [
    ...groups.value.map((g) => ({ value: `group:${g.key}`, label: t('subRules.toGroup', { name: g.name.trim() || t('subRules.unnamed') }) })),
    ...props.customer.lines.map((l) => ({ value: `line:${l.id}`, label: t('subRules.toLine', { name: lineLabel(l) }) })),
    ...gone.map((v) => ({ value: v, label: t('subRules.toLine', { name: goneLabel(Number(v.slice(5))) }) })),
    { value: 'proxy', label: t('subRules.toProxy') },
    { value: 'direct', label: t('subRules.toDirect') },
    { value: 'reject', label: t('subRules.toReject') },
  ];
});

function addGroup() {
  groups.value.push({ key: nextKey++, name: '', type: 'select', lines: [], exclusive: false });
}
function removeGroup(i: number) {
  const [g] = groups.value.splice(i, 1);
  // 指向它的规则改成走代理,不留一个不存在的去向
  for (const r of rules.value) if (r.to === `group:${g.key}`) r.to = 'proxy';
}
function addRule() {
  rules.value.push({ match: '', to: groups.value[0] ? `group:${groups.value[0].key}` : props.customer.lines[0] ? `line:${props.customer.lines[0].id}` : 'proxy' });
}
function moveRule(i: number, d: number) {
  const j = i + d;
  if (j < 0 || j >= rules.value.length) return;
  const list = rules.value;
  [list[i], list[j]] = [list[j], list[i]];
}

// 「常用网站」:清单有几十 KB,打开弹窗才取
const presets = ref<SitePreset[]>([]);
onMounted(async () => {
  presets.value = (await import('../sitePresets')).SITE_PRESETS;
});
const presetOptions = computed<SelectOption<string>[]>(() => [{ value: '', label: t('subRules.presets') }, ...presets.value.map((p) => ({ value: p.name, label: t('subRules.presetItem', { name: p.name, n: p.match.length }) }))]);
const items = (text: string) => text.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
/** 把这个网站的域名接到条件后面,已经有的不重复加 */
function addPreset(r: RuleRow, name: string) {
  const preset = presets.value.find((p) => p.name === name);
  if (!preset) return;
  r.match = [...new Set([...items(r.match), ...preset.match])].join('\n');
}

const toTarget = (v: string): SubTarget => {
  if (v.startsWith('line:')) return { kind: 'line', line_id: Number(v.slice(5)) };
  if (v.startsWith('group:')) return { kind: 'group', name: groups.value.find((g) => `group:${g.key}` === v)?.name.trim() ?? '' };
  return { kind: v as 'proxy' | 'direct' | 'reject' };
};

const saving = ref(false);
async function save() {
  if (saving.value) return;
  saving.value = true;
  try {
    const body = {
      groups: groups.value.map((g) => ({ name: g.name.trim(), type: g.type, lines: g.lines, ...(g.exclusive ? { exclusive: true } : {}) })),
      rules: rules.value.map((r) => ({ match: items(r.match), to: toTarget(r.to) })),
    };
    await api.updateCustomer(props.customer.id, { sub_rules: body.groups.length || body.rules.length ? body : null });
    toast(t('subRules.saved'));
    emit('done');
  } catch (e) {
    toastError(e);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <fieldset class="sub-rules" :disabled="saving">
    <p class="muted small">{{ t('subRules.hint') }}</p>

    <section>
      <div class="row head">
        <h3>{{ t('subRules.groups') }}</h3>
        <span class="muted small">{{ t('subRules.groupsHint') }}</span>
      </div>
      <div v-for="(g, i) in groups" :key="g.key" class="card group">
        <label class="field">{{ t('subRules.groupName') }}<input v-model="g.name" maxlength="30" spellcheck="false" :placeholder="t('subRules.groupNamePlaceholder')" /></label>
        <label class="field">{{ t('subRules.groupType') }}<Select v-model="g.type" :options="groupTypes" /></label>
        <label class="field">
          {{ t('subRules.groupLines') }}
          <MultiSelect v-model="g.lines" :options="lineOptions" :label="pickedLines(g)" :all-label="t('subRules.clearLines')" :aria-label="t('subRules.groupLines')" />
        </label>
        <button type="button" class="link danger del" @click="removeGroup(i)">{{ t('common.delete') }}</button>
        <label class="row small check only"><input v-model="g.exclusive" type="checkbox" />{{ t('subRules.groupExclusive') }}</label>
      </div>
      <p v-if="!customer.lines.length" class="muted small">{{ t('subRules.noLines') }}</p>
      <button v-else-if="groups.length < MAX_GROUPS" type="button" class="link add" @click="addGroup">{{ t('subRules.addGroup') }}</button>
    </section>

    <section>
      <div class="row head">
        <h3>{{ t('subRules.rules') }}</h3>
        <span class="muted small">{{ t('subRules.rulesHint') }}</span>
      </div>
      <div v-for="(r, i) in rules" :key="i" class="card">
        <div class="rule-head">
          <strong class="small">{{ t('subRules.ruleN', { n: i + 1 }) }}</strong>
          <span class="spacer" />
          <button type="button" class="link" :disabled="i === 0" :title="t('customers.ruleUp')" @click="moveRule(i, -1)">↑</button>
          <button type="button" class="link" :disabled="i === rules.length - 1" :title="t('customers.ruleDown')" @click="moveRule(i, 1)">↓</button>
          <button type="button" class="link danger" @click="rules.splice(i, 1)">{{ t('common.delete') }}</button>
        </div>
        <div class="rule-body">
          <label class="field match">
            {{ t('subRules.match') }}
            <textarea v-model="r.match" rows="4" spellcheck="false" :placeholder="t('subRules.matchPlaceholder')" />
          </label>
          <div class="side">
            <label class="field">{{ t('subRules.to') }}<Select v-model="r.to" :options="targets" :aria-label="t('subRules.to')" /></label>
            <label class="field">
              {{ t('subRules.presetsLabel') }}
              <Select model-value="" :options="presetOptions" searchable :search-placeholder="t('subRules.presetSearch')" :aria-label="t('subRules.presetsLabel')" @update:model-value="addPreset(r, $event)" />
            </label>
          </div>
        </div>
      </div>
      <button v-if="rules.length < MAX_RULES" type="button" class="link add" @click="addRule">{{ t('subRules.addRule') }}</button>
    </section>

    <div class="row actions">
      <button class="primary" @click="save">{{ saving ? t('common.saving') : t('common.save') }}</button>
      <span class="muted small">{{ t('subRules.saveHint') }}</span>
    </div>
  </fieldset>
</template>

<style scoped>
.sub-rules {
  display: flex;
  flex-direction: column;
  gap: 18px;
  border: none;
  margin: 0;
  padding: 0;
  min-width: 0;
}
.sub-rules p {
  margin: 0;
}
section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.head {
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}
h3 {
  margin: 0;
  font-size: 14px;
}
.card {
  border: 1px solid var(--rule);
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.card.group {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.6fr) auto;
  gap: 12px;
  align-items: end;
}
.del {
  padding-bottom: 6px;
}
.only {
  grid-column: 1 / -1;
}
.rule-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.rule-body {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr);
  gap: 12px;
}
.side {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.match textarea {
  resize: vertical;
  min-height: 92px;
  font-family: var(--mono, monospace);
  font-size: 13px;
}
.add {
  align-self: flex-start;
}
.actions {
  gap: 12px;
  flex-wrap: wrap;
}
@media (max-width: 640px) {
  .card.group,
  .rule-body {
    grid-template-columns: minmax(0, 1fr);
  }
  .del {
    justify-self: start;
    padding-bottom: 0;
  }
}
</style>
