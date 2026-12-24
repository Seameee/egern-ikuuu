#!/usr/bin/env node
// 从 https://ikuuu.eu/（失败则 https://ikuuu.one/）解析 iKuuu 最新域名，
// 把 MITM 主机名列表自动写入 ikuuu-checkin.yaml（GitHub Actions 定时运行）。
// 解析逻辑与 scripts/ikuuu-checkin.js 保持一致的页面结构：
//   const DOMAINS = [ { url: 'https://ikuuu.top/', name: 'ikuuu.top', description: '主要域名' }, ... ];
// 被 // 注释掉的旧域名忽略。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODULE_YAML = path.join(ROOT, 'ikuuu-checkin.yaml');
const DOMAIN_INFO_URLS = ['https://ikuuu.eu/', 'https://ikuuu.one/'];
// 已知域名始终保留（即使发布页暂时只列出一部分）
const KNOWN_DOMAINS = [
  'https://ikuuu.top',
  'https://ikuuu.pw',
  'https://ikuuu.ch',
  'https://ikuuu.one',
  'https://ikuuu.eu',
];
const START = '# domain-sync:start';
const END = '# domain-sync:end';

export function normalizeBase(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

export function hostOf(base) {
  return normalizeBase(base)
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .toLowerCase();
}

export function parseDomainList(html) {
  const out = [];
  const seen = {};
  let block = String(html || '');
  const start = block.indexOf('const DOMAINS');
  if (start >= 0) {
    const end = block.indexOf('];', start);
    block = block.slice(start, end < 0 ? undefined : end + 2);
  }
  const clean = block
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n');
  const objRe = /\{[^{}]*\}/g;
  let m;
  while ((m = objRe.exec(clean))) {
    const body = m[0];
    const urlM = /url\s*:\s*['"](https?:\/\/[^'"]+)['"]/i.exec(body);
    if (!urlM) continue;
    const base = normalizeBase(urlM[1]);
    const host = hostOf(base);
    if (!host || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host)) continue;
    if (seen[host]) continue;
    seen[host] = true;
    out.push(base);
  }
  return out;
}

export function buildHostnames(domains) {
  const hosts = [];
  const seen = {};
  for (const base of [...KNOWN_DOMAINS, ...domains]) {
    const host = hostOf(base);
    if (!host || seen[host]) continue;
    seen[host] = true;
    hosts.push(host);
    hosts.push('www.' + host);
  }
  return hosts;
}

export function syncYaml(yamlText, domains) {
  const hosts = buildHostnames(domains);
  const block = [
    START,
    'mitm:',
    '  hostnames:',
    ...hosts.map((h) => '    - ' + h),
    END,
  ].join('\n');
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(esc(START) + '[\\s\\S]*?' + esc(END));
  if (!re.test(yamlText)) {
    throw new Error(`YAML 中缺少 ${START} / ${END} 标记`);
  }
  return yamlText.replace(re, block);
}

async function fetchText(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const resp = await fetch(url, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.text();
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveLatestDomains() {
  for (const url of DOMAIN_INFO_URLS) {
    try {
      const html = await fetchText(url);
      const list = parseDomainList(html);
      if (list.length) return { list, source: url };
    } catch (e) {
      console.warn(`fetch ${url} failed: ${e.message}`);
    }
  }
  return { list: [], source: null };
}

async function main() {
  const yamlText = fs.readFileSync(MODULE_YAML, 'utf8');
  const { list, source } = await resolveLatestDomains();
  if (!list.length) {
    console.warn('未解析到域名（发布页不可达？），保留现有 YAML 不变');
    return;
  }
  const next = syncYaml(yamlText, list);
  console.log(`解析来源：${source}`);
  console.log('最新域名：', list.join(', '));
  if (next === yamlText) {
    console.log('ikuuu-checkin.yaml 已是最新，无需修改');
  } else {
    fs.writeFileSync(MODULE_YAML, next, 'utf8');
    console.log('已更新 ikuuu-checkin.yaml 的 MITM 主机名列表');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error('sync-domains failed:', e);
    process.exit(1);
  });
}
