import assert from 'node:assert/strict';
import { test } from 'node:test';
import YAML from 'yaml';
import { InputError } from '../panels/repo';
import { parseNodes } from './nodes';
import { buildSingbox } from './singbox';
import { applyClashSubRules, hasSubRules, lineNodeKeys, linesInSubRules, normalizeMatch, parseSubRules, resolveForSingbox, storeSubRules, validSubRules, type SubRules } from './subRules';

const US = 'vless://11111111-1111-4111-8111-111111111111@203.0.113.10:443?type=tcp&security=reality&pbk=k&sid=ab#%E7%BE%8E%E5%9B%BD';
const HK = 'hysteria2://pass123@203.0.113.11:8443?sni=a.example.com#HK';
const JP = 'vless://22222222-2222-4222-8222-222222222222@203.0.113.12:443?type=tcp&security=reality&pbk=k&sid=ab#%E7%BE%8E%E5%9B%BD';

// subconverter 生成的样子:节点一行一个(名字被加了国旗、重名的改了名),分组和规则是块状写法
const CLASH = `port: 7890
mode: Rule
proxies:
  - {name: 🇺🇸 美国, server: 203.0.113.10, port: 443, type: vless, uuid: 11111111-1111-4111-8111-111111111111, tls: true}
  - {name: "🇭🇰 HK", server: 203.0.113.11, port: 8443, type: hysteria2, password: pass123, auth: pass123, udp: true}
  - {name: 🇺🇸 美国 2, server: 203.0.113.12, port: 443, type: vless, uuid: 22222222-2222-4222-8222-222222222222, tls: true}
proxy-groups:
  - name: 🚀 节点选择
    type: select
    proxies:
      - ♻️ 自动选择
      - 🇺🇸 美国
  - name: ♻️ 自动选择
    type: url-test
    url: http://www.gstatic.com/generate_204
    interval: 300
    proxies:
      - 🇺🇸 美国
rules:
  - DOMAIN-SUFFIX,local,DIRECT
  - GEOIP,CN,DIRECT
  - MATCH,🚀 节点选择
`;

const KEYS = lineNodeKeys([
  { line_id: 1, links: [US] },
  { line_id: 2, links: [HK] },
  { line_id: 3, links: [JP] },
]);

const cfg = (over: Partial<SubRules>): SubRules => ({ groups: [], rules: [], ...over });

test('条件的写法:域名、网址、通配都折成域名;full / keyword / IP / 网段;分类和正则不收', () => {
  assert.equal(normalizeMatch(' OpenAI.com '), 'openai.com');
  assert.equal(normalizeMatch('*.openai.com'), 'openai.com');
  assert.equal(normalizeMatch('+.openai.com'), 'openai.com');
  assert.equal(normalizeMatch('.openai.com.'), 'openai.com');
  assert.equal(normalizeMatch('domain:openai.com'), 'openai.com');
  assert.equal(normalizeMatch('https://chat.openai.com/c/abc?x=1'), 'chat.openai.com');
  assert.equal(normalizeMatch('chat.openai.com/c/abc'), 'chat.openai.com');
  assert.equal(normalizeMatch('lan'), 'lan');
  assert.equal(normalizeMatch('中文.com'), 'xn--fiq228c.com');
  assert.equal(normalizeMatch('full:Chat.OpenAI.com'), 'full:chat.openai.com');
  assert.equal(normalizeMatch('keyword:OpenAI'), 'keyword:openai');
  assert.equal(normalizeMatch('1.2.3.4'), '1.2.3.4');
  assert.equal(normalizeMatch('203.0.113.0/24'), '203.0.113.0/24');
  assert.equal(normalizeMatch('2001:DB8::/32'), '2001:db8::/32');
  assert.equal(normalizeMatch('[2001:db8::1]'), '2001:db8::1');
  for (const bad of ['', 'geosite:openai', 'geoip:cn', 'regexp:.*', 'a b.com', 'a,b.com', '1.2.3.0/33', 'keyword:a b', '-bad-.com', 'full:', 'http://']) {
    assert.throws(() => normalizeMatch(bad), InputError, bad);
  }
});

test('校验:分组名、类型、线路要是这位客户的;规则要有条件,去向的分组要存在;数量有上限', () => {
  const mine = new Set([1, 2]);
  assert.deepEqual(validSubRules(null, mine), { groups: [], rules: [] });
  assert.deepEqual(validSubRules('', mine), { groups: [], rules: [] });
  const ok = validSubRules(
    {
      groups: [{ name: ' AI ', type: 'url-test', lines: [1, 2, 1] }],
      rules: [
        { match: 'openai.com\nkeyword:gpt, openai.com', to: { kind: 'group', name: 'AI' } },
        { match: ['1.2.3.4'], to: { kind: 'line', line_id: 2 } },
        { match: ['ads.example.com'], to: { kind: 'reject' } },
      ],
    },
    mine,
  );
  assert.deepEqual(ok.groups, [{ name: 'AI', type: 'url-test', lines: [1, 2] }]);
  assert.deepEqual(ok.rules[0], { match: ['openai.com', 'keyword:gpt'], to: { kind: 'group', name: 'AI' } });
  assert.deepEqual(linesInSubRules(ok), new Set([1, 2]));

  const bad = (raw: unknown, re: RegExp) => assert.throws(() => validSubRules(raw, mine), (e: Error) => e instanceof InputError && re.test(e.message), JSON.stringify(raw));
  bad([], /groups, rules/);
  bad({ groups: [{ name: '', lines: [1] }] }, /要有名字/);
  bad({ groups: [{ name: 'a,b', lines: [1] }] }, /逗号/);
  bad({ groups: [{ name: 'DIRECT', lines: [1] }] }, /客户端自己用的/);
  bad({ groups: [{ name: 'x'.repeat(31), lines: [1] }] }, /30/);
  bad({ groups: [{ name: 'a', lines: [1] }, { name: 'a', lines: [2] }] }, /重复/);
  bad({ groups: [{ name: 'a', type: 'relay', lines: [1] }] }, /类型/);
  bad({ groups: [{ name: 'a', lines: [] }] }, /至少要选一条线路/);
  bad({ groups: [{ name: 'a', lines: [9] }] }, /不是这位客户的/);
  bad({ rules: [{ match: [], to: { kind: 'direct' } }] }, /第 1 条规则没填条件/);
  bad({ rules: [{ match: ['geosite:cn'], to: { kind: 'direct' } }] }, /第 1 条规则:.*不能写分类/);
  bad({ rules: [{ match: ['a.com'], to: { kind: 'group', name: '没有' } }] }, /分组「没有」不存在/);
  bad({ rules: [{ match: ['a.com'], to: { kind: 'line', line_id: 9 } }] }, /不是这位客户的/);
  bad({ rules: [{ match: ['a.com'], to: { kind: 'socks' } }] }, /去向只能是/);
  bad({ groups: Array.from({ length: 11 }, (_, i) => ({ name: `g${i}`, lines: [1] })) }, /最多 10 个分组/);
  bad({ rules: Array.from({ length: 31 }, () => ({ match: ['a.com'], to: { kind: 'direct' } })) }, /最多 30 条/);
  bad({ rules: [{ match: Array.from({ length: 501 }, (_, i) => `a${i}.com`), to: { kind: 'direct' } }] }, /最多 500 项/);
});

test('存取:没配存空串;坏的 JSON 当没配', () => {
  assert.equal(storeSubRules({ groups: [], rules: [] }), '');
  const one = cfg({ rules: [{ match: ['a.com'], to: { kind: 'direct' } }] });
  assert.deepEqual(parseSubRules(storeSubRules(one)), one);
  assert.equal(hasSubRules(parseSubRules('{oops')), false);
  assert.equal(hasSubRules(parseSubRules(null)), false);
});

test('Clash:分组接在最后、规则插在最前,按地址认节点(名字被加了国旗也认得出),原来的内容一字不动', () => {
  const out = applyClashSubRules(
    CLASH,
    cfg({
      groups: [{ name: 'AI', type: 'url-test', lines: [1, 3] }, { name: '备用', type: 'fallback', lines: [2] }, { name: '手动', type: 'select', lines: [2, 1] }],
      rules: [
        { match: ['openai.com', 'full:chat.example.com', 'keyword:gpt'], to: { kind: 'group', name: 'AI' } },
        { match: ['203.0.113.0/24', '2001:db8::1', '8.8.8.8'], to: { kind: 'line', line_id: 2 } },
        { match: ['intra.example.com'], to: { kind: 'direct' } },
        { match: ['ads.example.com'], to: { kind: 'reject' } },
        { match: ['must.example.com'], to: { kind: 'proxy' } },
      ],
    }),
    KEYS,
  );
  const doc = YAML.parse(out);
  assert.deepEqual(doc.proxies, YAML.parse(CLASH).proxies);
  assert.deepEqual(doc['proxy-groups'].slice(0, 2), YAML.parse(CLASH)['proxy-groups']);
  assert.deepEqual(doc['proxy-groups'].slice(2), [
    { name: 'AI', type: 'url-test', url: 'http://www.gstatic.com/generate_204', interval: 300, tolerance: 50, proxies: ['🇺🇸 美国', '🇺🇸 美国 2'] },
    { name: '备用', type: 'fallback', url: 'http://www.gstatic.com/generate_204', interval: 300, proxies: ['🇭🇰 HK'] },
    { name: '手动', type: 'select', proxies: ['🇭🇰 HK', '🇺🇸 美国'] },
  ]);
  assert.deepEqual(doc.rules, [
    'DOMAIN,chat.example.com,AI',
    'DOMAIN-SUFFIX,openai.com,AI',
    'DOMAIN-KEYWORD,gpt,AI',
    'IP-CIDR,203.0.113.0/24,🇭🇰 HK,no-resolve',
    'IP-CIDR6,2001:db8::1/128,🇭🇰 HK,no-resolve',
    'IP-CIDR,8.8.8.8/32,🇭🇰 HK,no-resolve',
    'DOMAIN-SUFFIX,intra.example.com,DIRECT',
    'DOMAIN-SUFFIX,ads.example.com,REJECT',
    'DOMAIN-SUFFIX,must.example.com,🚀 节点选择',
    'DOMAIN-SUFFIX,local,DIRECT',
    'GEOIP,CN,DIRECT',
    'MATCH,🚀 节点选择',
  ]);
  // 只插行:rules: 之前的原文、原来的规则都原封不动
  assert.ok(out.startsWith(CLASH.slice(0, CLASH.indexOf('rules:'))));
  assert.ok(out.endsWith(CLASH.slice(CLASH.indexOf('  - DOMAIN-SUFFIX,local'))));
});

test('Clash:线路这次没出节点的规则和分组不出;分组和已有的撞名就改名;没配、认不出的配置原样返回', () => {
  const out = applyClashSubRules(
    CLASH,
    cfg({
      groups: [{ name: '空的', type: 'select', lines: [9] }, { name: '🚀 节点选择', type: 'select', lines: [1, 9] }],
      rules: [
        { match: ['a.com'], to: { kind: 'line', line_id: 9 } },
        { match: ['b.com'], to: { kind: 'group', name: '空的' } },
        { match: ['c.com'], to: { kind: 'group', name: '🚀 节点选择' } },
      ],
    }),
    KEYS,
  );
  const doc = YAML.parse(out);
  assert.deepEqual(doc['proxy-groups'].slice(2), [{ name: '🚀 节点选择 2', type: 'select', proxies: ['🇺🇸 美国'] }]);
  assert.deepEqual(doc.rules.slice(0, 2), ['DOMAIN-SUFFIX,c.com,🚀 节点选择 2', 'DOMAIN-SUFFIX,local,DIRECT']);

  const one = cfg({ rules: [{ match: ['a.com'], to: { kind: 'direct' } }] });
  assert.equal(applyClashSubRules(CLASH, cfg({}), KEYS), CLASH);
  assert.equal(applyClashSubRules(CLASH, cfg({ rules: [{ match: ['a.com'], to: { kind: 'line', line_id: 9 } }] }), KEYS), CLASH);
  assert.equal(applyClashSubRules('clash|x|vless://a', one, KEYS), 'clash|x|vless://a');
  assert.equal(applyClashSubRules('proxies:\n  - {name: a\nproxy-groups:\nrules:\n', one, KEYS), 'proxies:\n  - {name: a\nproxy-groups:\nrules:\n');
  // 节点名里带逗号:Clash 的规则写不出来,这条不出
  const comma = CLASH.replace('"🇭🇰 HK"', '"HK, 1"');
  assert.deepEqual(YAML.parse(applyClashSubRules(comma, cfg({ rules: [{ match: ['a.com'], to: { kind: 'line', line_id: 2 } }] }), KEYS)).rules, YAML.parse(CLASH).rules);
});

test('sing-box:分组是出站,规则排在国内直连之前;拦截用 reject,直连走 DIRECT', () => {
  const nodes = parseNodes([US, HK, JP]);
  const custom = resolveForSingbox(
    cfg({
      groups: [{ name: 'AI', type: 'url-test', lines: [1, 3] }, { name: '手动', type: 'select', lines: [2] }, { name: '自动选择', type: 'select', lines: [2] }],
      rules: [
        { match: ['openai.com', 'full:chat.example.com', 'keyword:gpt', '8.8.8.8'], to: { kind: 'group', name: 'AI' } },
        { match: ['intra.example.com'], to: { kind: 'direct' } },
        { match: ['ads.example.com'], to: { kind: 'reject' } },
        { match: ['must.example.com'], to: { kind: 'proxy' } },
        { match: ['gone.example.com'], to: { kind: 'line', line_id: 9 } },
      ],
    }),
    nodes,
    KEYS,
    { proxy: '节点选择', taken: ['节点选择', '自动选择', 'DIRECT'] },
  );
  const conf = buildSingbox(nodes, { legacyDns: false, insecure: true, custom }) as any;
  const by = (tag: string) => conf.outbounds.find((o: any) => o.tag === tag);
  assert.deepEqual(by('AI').outbounds, ['美国', '美国 2']);
  assert.equal(by('AI').type, 'urltest');
  assert.deepEqual(by('手动'), { tag: '手动', type: 'selector', interrupt_exist_connections: true, outbounds: ['HK'] });
  assert.deepEqual(by('自动选择 2').outbounds, ['HK']);
  const rules = conf.route.rules as any[];
  const at = rules.findIndex((r) => r.clash_mode === '全局代理');
  assert.deepEqual(rules.slice(at + 1, at + 5), [
    { domain: ['chat.example.com'], domain_suffix: ['openai.com'], domain_keyword: ['gpt'], ip_cidr: ['8.8.8.8/32'], action: 'route', outbound: 'AI' },
    { domain_suffix: ['intra.example.com'], action: 'route', outbound: 'DIRECT' },
    { domain_suffix: ['ads.example.com'], action: 'reject' },
    { domain_suffix: ['must.example.com'], action: 'route', outbound: '节点选择' },
  ]);
  assert.deepEqual(rules[at + 5], { rule_set: ['geosite-cn', 'geoip-cn'], action: 'route', outbound: 'DIRECT' });
  // 没配的和原来一样
  assert.deepEqual(buildSingbox(nodes, { legacyDns: false, insecure: true }), buildSingbox(nodes, { legacyDns: false, insecure: true, custom: { groups: [], rules: [] } }));
});

// 模板分组里三个节点都在,另有一个只匹配到香港的地区分组
const CLASH_ALL = `mode: Rule
proxies:
  - {name: 🇺🇸 美国, server: 203.0.113.10, port: 443, type: vless, uuid: 11111111-1111-4111-8111-111111111111, tls: true}
  - {name: "🇭🇰 HK", server: 203.0.113.11, port: 8443, type: hysteria2, password: pass123, auth: pass123, udp: true}
  - {name: 🇺🇸 美国 2, server: 203.0.113.12, port: 443, type: vless, uuid: 22222222-2222-4222-8222-222222222222, tls: true}
proxy-groups:
  - name: 🚀 节点选择
    type: select
    proxies:
      - ♻️ 自动选择
      - 🇭🇰 香港节点
      - DIRECT
      - 🇺🇸 美国
      - 🇭🇰 HK
      - 🇺🇸 美国 2
  - name: ♻️ 自动选择
    type: url-test
    url: http://www.gstatic.com/generate_204
    interval: 300
    tolerance: 50
    proxies:
      - 🇺🇸 美国
      - 🇭🇰 HK
      - 🇺🇸 美国 2
  - name: 🇭🇰 香港节点
    type: url-test
    url: http://www.gstatic.com/generate_204
    interval: 300
    proxies:
      - 🇭🇰 HK
rules:
  - GEOIP,CN,DIRECT
  - MATCH,🚀 节点选择
`;

test('专用分组:组里的线路从模板分组里拿掉,只留在自建分组;拿空的分组放 DIRECT;全是专用的就不拿', () => {
  // 校验:只收布尔值,false 不存
  assert.deepEqual(validSubRules({ groups: [{ name: 'GPT', lines: [1], exclusive: true }, { name: 'B', lines: [2], exclusive: false }] }, new Set([1, 2])).groups, [
    { name: 'GPT', type: 'select', lines: [1], exclusive: true },
    { name: 'B', type: 'select', lines: [2] },
  ]);
  assert.throws(() => validSubRules({ groups: [{ name: 'GPT', lines: [1], exclusive: 'yes' }] }, new Set([1])), /exclusive/);

  const gpt = cfg({ groups: [{ name: 'GPT', type: 'select', lines: [2, 3], exclusive: true }], rules: [{ match: ['openai.com'], to: { kind: 'group', name: 'GPT' } }] });
  const out = applyClashSubRules(CLASH_ALL, gpt, KEYS);
  const doc = YAML.parse(out);
  const members = Object.fromEntries(doc['proxy-groups'].map((g: any) => [g.name, g.proxies]));
  assert.deepEqual(members, {
    '🚀 节点选择': ['♻️ 自动选择', '🇭🇰 香港节点', 'DIRECT', '🇺🇸 美国'],
    '♻️ 自动选择': ['🇺🇸 美国'],
    '🇭🇰 香港节点': ['DIRECT'],
    GPT: ['🇭🇰 HK', '🇺🇸 美国 2'],
  });
  // 分组的其它字段、节点、规则都还在
  assert.deepEqual([doc['proxy-groups'][1].type, doc['proxy-groups'][1].interval, doc['proxy-groups'][1].tolerance], ['url-test', 300, 50]);
  assert.equal(doc.proxies.length, 3);
  assert.deepEqual(doc.rules, ['DOMAIN-SUFFIX,openai.com,GPT', 'GEOIP,CN,DIRECT', 'MATCH,🚀 节点选择']);
  assert.ok(out.startsWith(CLASH_ALL.slice(0, CLASH_ALL.indexOf('proxy-groups:'))));

  // 没设专用:模板分组一字不动
  const plain = applyClashSubRules(CLASH_ALL, cfg({ groups: [{ name: 'GPT', type: 'select', lines: [2, 3] }] }), KEYS);
  assert.ok(plain.startsWith(CLASH_ALL.slice(0, CLASH_ALL.indexOf('rules:')).trimEnd()));

  // 三条线路全是专用的:拿掉就没有普通节点了,不拿
  const all = YAML.parse(applyClashSubRules(CLASH_ALL, cfg({ groups: [{ name: 'GPT', type: 'select', lines: [1, 2, 3], exclusive: true }] }), KEYS));
  assert.deepEqual(all['proxy-groups'][1].proxies, ['🇺🇸 美国', '🇭🇰 HK', '🇺🇸 美国 2']);
  assert.deepEqual(all['proxy-groups'][3].proxies, ['🇺🇸 美国', '🇭🇰 HK', '🇺🇸 美国 2']);

  // 专用分组的线路这次没出节点:分组不出,也不拿谁
  const gone = applyClashSubRules(CLASH_ALL, cfg({ groups: [{ name: 'GPT', type: 'select', lines: [9], exclusive: true }], rules: [{ match: ['a.com'], to: { kind: 'direct' } }] }), KEYS);
  assert.deepEqual(YAML.parse(gone)['proxy-groups'][1].proxies, ['🇺🇸 美国', '🇭🇰 HK', '🇺🇸 美国 2']);

  // sing-box:节点选择 / 自动选择里没有专用的节点,自建分组里有;全是专用的照常都放
  const nodes = parseNodes([US, HK, JP]);
  const names = { proxy: '节点选择', taken: ['节点选择', '自动选择', 'DIRECT'] };
  const conf = buildSingbox(nodes, { legacyDns: false, insecure: true, custom: resolveForSingbox(gpt, nodes, KEYS, names) }) as any;
  const by = (c: any, tag: string) => c.outbounds.find((o: any) => o.tag === tag).outbounds;
  assert.deepEqual([by(conf, '节点选择'), by(conf, '自动选择'), by(conf, 'GPT')], [['自动选择', '美国'], ['美国'], ['HK', '美国 2']]);
  const full = buildSingbox(nodes, { legacyDns: false, insecure: true, custom: resolveForSingbox(cfg({ groups: [{ name: 'GPT', type: 'select', lines: [1, 2, 3], exclusive: true }] }), nodes, KEYS, names) }) as any;
  assert.deepEqual(by(full, '自动选择'), ['美国', 'HK', '美国 2']);
});
