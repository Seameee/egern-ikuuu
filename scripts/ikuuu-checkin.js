// iKuuu 每日自动签到（Egern schedule / generic 脚本）
//
// 域名不写死：每次运行先从 https://ikuuu.eu/（失败则 https://ikuuu.one/）解析
// 「iKuuuVPN 最新域名」页面里的 DOMAINS 列表，按页面顺序（主要域名 → 备用域名）
// 依次尝试。解析失败才回退到上次缓存 / ikuuu.top、ikuuu.pw。
//
// 1) schedule：每天定时用 capture 脚本保存的 Cookie POST /user/checkin；
//    签到接口本身不需要极验，只有登录时需要（手机上正常登录一次即可过）。
// 2) generic：在 Egern 脚本页手动运行「立即签到」，签完返回一个状态小组件预览。
//
// Cookie 失效时：推送通知，点通知直接打开最新域名的登录页，登录一次即可自动续上。
// 签到接口逻辑参考：https://github.com/qqhsx/sign_ikuuu

const DOMAIN_INFO_URLS = ['https://ikuuu.eu/', 'https://ikuuu.one/'];
const FALLBACK_DOMAINS = ['https://ikuuu.top', 'https://ikuuu.pw'];
const STORAGE_KEY = 'ikuuu_accounts';
const LAST_KEY = 'ikuuu_last_checkin';
const DOMAIN_CACHE_KEY = 'ikuuu_domains';
const DEFAULT_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) ' +
  'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

function maskEmail(email) {
  if (!email || !email.includes('@')) return email || '未知账号';
  const at = email.lastIndexOf('@');
  const name = email.slice(0, at);
  const domain = email.slice(at + 1);
  let masked;
  if (name.length <= 1) masked = name;
  else if (name.length === 2) masked = name[0] + '*';
  else masked = name[0] + '*'.repeat(name.length - 2) + name.slice(-1);
  return `${masked}@${domain}`;
}

function normalizeBase(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function hostOf(base) {
  return normalizeBase(base)
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .toLowerCase();
}

// 从 https://ikuuu.eu/ 页面解析最新域名列表：
//   const DOMAINS = [
//       { url: 'https://ikuuu.top/', name: 'ikuuu.top', description: '主要域名' },
//       { url: 'https://ikuuu.pw/', name: 'ikuuu.pw', description: '备用域名 1' },
//       // { url: 'https://ikuuu.ch/', ... },   <- 被注释掉的旧域名要忽略
//   ];
function parseDomainList(html) {
  const out = [];
  const seen = {};
  let block = String(html || '');
  const start = block.indexOf('const DOMAINS');
  if (start >= 0) {
    const end = block.indexOf('];', start);
    block = block.slice(start, end < 0 ? undefined : end + 2);
  }
  // 去掉整行被 // 注释的条目（URL 里的 // 不在这里，按整行匹配不会误伤）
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

// 从域名发布页解析最新域名；两个入口都失败时退到缓存 / 内置默认
async function resolveDomains(ctx) {
  for (const infoUrl of DOMAIN_INFO_URLS) {
    try {
      const resp = await ctx.http.get(infoUrl, { timeout: 10000, redirect: 'follow' });
      if (!resp || resp.status < 200 || resp.status >= 300) continue;
      const html = await resp.text();
      const list = parseDomainList(html);
      if (list.length) {
        ctx.storage.setJSON(DOMAIN_CACHE_KEY, { list: list, source: infoUrl, at: Date.now() });
        return { list: list, source: infoUrl, fresh: true };
      }
    } catch (e) {
      // 换下一个入口
    }
  }
  const cached = ctx.storage.getJSON(DOMAIN_CACHE_KEY);
  if (cached && Array.isArray(cached.list) && cached.list.length) {
    return { list: cached.list.slice(), source: cached.source || 'cache', fresh: false };
  }
  return { list: FALLBACK_DOMAINS.slice(), source: 'fallback', fresh: false };
}

async function checkinOn(ctx, account, base) {
  const headers = {
    origin: base,
    referer: base + '/user',
    'x-requested-with': 'XMLHttpRequest',
    accept: 'application/json, text/javascript, */*; q=0.01',
    'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'user-agent': account.ua || DEFAULT_UA,
    cookie: account.cookie,
  };

  let resp;
  try {
    resp = await ctx.http.post(base + '/user/checkin', {
      headers: headers,
      timeout: 12000,
      redirect: 'manual', // 未登录时接口会 302 到 /auth/login，手动接管便于识别
    });
  } catch (e) {
    return { ok: false, expired: false, msg: `网络异常：${(e && e.message) || e}` };
  }

  if (resp.status >= 300 && resp.status < 400) {
    return { ok: false, expired: true, msg: 'Cookie 已失效（被重定向到登录页）' };
  }
  if (resp.status === 401 || resp.status === 403) {
    return { ok: false, expired: true, msg: `Cookie 已失效（HTTP ${resp.status}）` };
  }

  let text = '';
  try {
    text = await resp.text();
  } catch (e) {}

  let data = null;
  try {
    data = JSON.parse(text);
  } catch (e) {}

  if (!data) {
    if (text.includes('登录') || /login/i.test(text)) {
      return { ok: false, expired: true, msg: 'Cookie 已失效（返回登录页）' };
    }
    return { ok: false, expired: false, msg: `HTTP ${resp.status}，返回非 JSON 内容` };
  }

  const ret = data.ret;
  const msg = data.msg || '未知结果';
  if (ret == 1) return { ok: true, msg: msg }; // 签到成功
  if (ret == 0 && msg.includes('签到')) return { ok: true, msg: msg }; // 今日已签到
  if (msg.includes('登录') || String(msg).toLowerCase().includes('login')) {
    return { ok: false, expired: true, msg: msg };
  }
  return { ok: false, expired: false, msg: msg };
}

function candidateBases(resolvedList, account) {
  const list = [];
  const seen = {};
  const add = (base) => {
    const b = normalizeBase(base);
    const h = hostOf(b);
    if (!b || !h || seen[h]) return;
    seen[h] = true;
    list.push(b);
  };
  // 以 ikuuu.eu 发布的最新域名顺序为准
  for (const base of resolvedList) add(base);
  // 再补上 Cookie 捕获时的域名（会话万一按域名分开时的兜底）
  if (account && account.host) add('https://' + account.host);
  return list;
}

function buildWidget(title, lines, accent, loginUrl) {
  const children = [
    {
      type: 'text',
      text: title,
      font: { size: 'headline', weight: 'bold' },
      textColor: '#FFFFFF',
    },
  ];
  for (const line of lines) {
    children.push({
      type: 'text',
      text: line,
      font: { size: 'footnote' },
      textColor: accent || '#C7D2E5',
      maxLines: 3,
      minScale: 0.7,
    });
  }
  return {
    type: 'widget',
    url: loginUrl,
    padding: 16,
    gap: 6,
    backgroundColor: '#17233D',
    children: children,
  };
}

export default async function (ctx) {
  const isSchedule = !!ctx.cron;
  const resolved = await resolveDomains(ctx);
  const primaryBase = resolved.list[0] || FALLBACK_DOMAINS[0];
  const loginUrl = primaryBase + '/auth/login';

  const accounts = ctx.storage.getJSON(STORAGE_KEY) || {};
  const emails = Object.keys(accounts);

  if (!emails.length) {
    const title = 'iKuuu · 尚未登录';
    const lines = ['请先打开登录页登录一次（验证码手动过），之后每天自动签到。'];
    ctx.notify({
      title: title,
      body: lines[0] + '\n' + loginUrl,
      action: { type: 'openUrl', url: loginUrl },
    });
    if (!isSchedule) return buildWidget(title, lines, '#F5C26B', loginUrl);
    return;
  }

  const resultLines = [];
  let needLogin = false;
  let failed = false;

  for (const email of emails) {
    const account = accounts[email];
    const bases = candidateBases(resolved.list, account);

    let picked = null;
    let last = null;
    for (const base of bases) {
      const r = await checkinOn(ctx, account, base);
      last = Object.assign({ base: base }, r);
      if (r.ok) {
        picked = last;
        break;
      }
      // 认证失效 / 网络错误 / 服务端异常都换下一个域名再试
    }

    const name = maskEmail(email);
    let line;
    if (picked) {
      line = `✅ ${name}：${picked.msg}`;
      account.expired = false;
      account.lastDomain = hostOf(picked.base);
    } else if (last && last.expired) {
      line = `⚠️ ${name}：${last.msg}`;
      account.expired = true;
      needLogin = true;
      failed = true;
    } else {
      line = `❌ ${name}：${(last && last.msg) || '签到失败'}`;
      failed = true;
    }
    account.lastResult = line;
    account.lastCheckedAt = Date.now();
    resultLines.push(line);
  }

  ctx.storage.setJSON(STORAGE_KEY, accounts);
  ctx.storage.setJSON(LAST_KEY, {
    at: Date.now(),
    domainSource: resolved.source,
    domains: resolved.list,
    needLogin: needLogin,
    failed: failed,
    lines: resultLines,
  });

  const summary = resultLines.join('\n');

  if (needLogin) {
    ctx.notify({
      title: 'iKuuu Cookie 已失效',
      body: summary + '\n点这里重新登录一次，Cookie 会自动续上。',
      action: { type: 'openUrl', url: loginUrl },
    });
  } else {
    ctx.notify({
      title: failed ? 'iKuuu 签到异常' : 'iKuuu 签到完成',
      body: summary,
    });
  }

  if (!isSchedule) {
    const title = needLogin
      ? 'iKuuu · 需重新登录'
      : failed
      ? 'iKuuu · 签到异常'
      : 'iKuuu · 已签到';
    return buildWidget(title, resultLines, needLogin ? '#F5C26B' : '#C7D2E5', loginUrl);
  }
}
