#!/usr/bin/env node
// 生成 web/src/sitePresets.ts:分流规则里「常用网站」的域名清单。
// 数据取自 MetaCubeX/meta-rules-dat(meta 分支,按分类拆好的域名列表),发版前想更新清单就重跑一遍:
//   node scripts/site-presets.mjs
// 清单是生成时的快照,写进规则以后就是普通域名,和客户端自带的分类库无关。

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo';

/** [显示的名字, 域名分类, IP 分类(可选)] */
const SITES = [
  ['ChatGPT / OpenAI', 'openai'],
  ['Claude', 'anthropic'],
  ['Gemini', 'google-gemini'],
  ['Grok', 'xai'],
  ['Perplexity', 'perplexity'],
  ['Cursor', 'cursor'],
  ['Netflix', 'netflix'],
  ['Disney+', 'disney'],
  ['YouTube', 'youtube'],
  ['HBO / Max', 'hbo'],
  ['Prime Video', 'primevideo'],
  ['Spotify', 'spotify'],
  ['TikTok', 'tiktok'],
  ['Telegram', 'telegram', 'telegram'],
  ['X / Twitter', 'twitter'],
  ['Instagram', 'instagram'],
  ['Facebook', 'facebook'],
  ['WhatsApp', 'whatsapp'],
  ['Discord', 'discord'],
  ['Reddit', 'reddit'],
  ['Twitch', 'twitch'],
  ['GitHub', 'github'],
  ['Steam', 'steam'],
  ['PayPal', 'paypal'],
  ['Binance', 'binance'],
  ['OKX', 'okx'],
  ['Bybit', 'bybit'],
  ['Bilibili', 'bilibili'],
  ['Speedtest', 'speedtest'],
];

async function list(path) {
  const res = await fetch(`${BASE}/${path}.list`);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return (await res.text()).split('\n').map((l) => l.trim()).filter(Boolean);
}

const out = [];
for (const [name, site, ip] of SITES) {
  // 「+.域名」= 连同子域名;不带前缀 = 只这一个域名
  const domains = (await list(`geosite/${site}`)).map((l) => (l.startsWith('+.') ? l.slice(2) : `full:${l}`));
  const ips = ip ? await list(`geoip/${ip}`) : [];
  const match = [...new Set([...domains, ...ips])].filter((x) => /^(full:)?[a-z0-9._:/-]+$/i.test(x));
  if (!match.length || match.length > 500) throw new Error(`${name}: ${match.length} 项`);
  out.push({ name, match });
  console.log(`${name}: ${match.length}`);
}

const file = join(dirname(fileURLToPath(import.meta.url)), '../web/src/sitePresets.ts');
writeFileSync(
  file,
  `// 分流规则里「常用网站」的域名清单。由 scripts/site-presets.mjs 生成,别手改;要更新就重跑那个脚本。
// 域名 = 连同子域名,full: = 只这一个域名,另有 IP 段(Telegram)。

export interface SitePreset {
  name: string;
  match: string[];
}

export const SITE_PRESETS: SitePreset[] = ${JSON.stringify(out, null, 1).replace(/\n\s+"/g, ' "').replace(/\n\s+\]/g, ' ]')};
`,
);
