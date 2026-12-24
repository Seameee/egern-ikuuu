// iKuuu 每日自动签到（Egern schedule / generic 脚本）
//
// 1) schedule：每天定时用 capture 脚本保存的 Cookie POST /user/checkin；
//    签到接口本身不需要极验，只有登录时需要（手机上正常登录一次即可过）。
// 2) generic：在 Egern 脚本页手动运行「立即签到」，签完返回一个状态小组件预览。
//
// Cookie 失效时：推送通知，点通知直接打开登录页，登录一次即可自动续上。
// 签到接口逻辑参考：https://github.com/qqhsx/sign_ikuuu

const BASE = 'https://ikuuu.top';
const CHECKIN_URL = BASE + '/user/checkin';
const LOGIN_URL = BASE + '/auth/login';
const STORAGE_KEY = 'ikuuu_accounts';
const LAST_KEY = 'ikuuu_last_checkin';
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

async function checkinOne(ctx, account) {
  const headers = {
    origin: BASE,
    referer: BASE + '/user',
    'x-requested-with': 'XMLHttpRequest',
    accept: 'application/json, text/javascript, */*; q=0.01',
    'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'user-agent': account.ua || DEFAULT_UA,
    cookie: account.cookie,
  };

  let resp;
  try {
    resp = await ctx.http.post(CHECKIN_URL, {
      headers: headers,
      timeout: 15000,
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

function buildWidget(title, lines, accent) {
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
    url: LOGIN_URL,
    padding: 16,
    gap: 6,
    backgroundColor: '#17233D',
    children: children,
  };
}

export default async function (ctx) {
  const isSchedule = !!ctx.cron;
  const accounts = ctx.storage.getJSON(STORAGE_KEY) || {};
  const emails = Object.keys(accounts);

  if (!emails.length) {
    const title = 'iKuuu · 尚未登录';
    const lines = ['请先打开登录页登录一次（验证码手动过），之后每天自动签到。'];
    ctx.notify({
      title: title,
      body: lines[0],
      action: { type: 'openUrl', url: LOGIN_URL },
    });
    if (!isSchedule) return buildWidget(title, lines, '#F5C26B');
    return;
  }

  const resultLines = [];
  let needLogin = false;
  let failed = false;

  for (const email of emails) {
    const account = accounts[email];
    const r = await checkinOne(ctx, account);
    const name = maskEmail(email);
    let line;
    if (r.ok) {
      line = `✅ ${name}：${r.msg}`;
      account.expired = false;
    } else if (r.expired) {
      line = `⚠️ ${name}：${r.msg}`;
      account.expired = true;
      needLogin = true;
      failed = true;
    } else {
      line = `❌ ${name}：${r.msg}`;
      failed = true;
    }
    account.lastResult = line;
    account.lastCheckedAt = Date.now();
    resultLines.push(line);
  }

  ctx.storage.setJSON(STORAGE_KEY, accounts);
  ctx.storage.setJSON(LAST_KEY, {
    at: Date.now(),
    needLogin: needLogin,
    failed: failed,
    lines: resultLines,
  });

  const summary = resultLines.join('\n');

  if (needLogin) {
    ctx.notify({
      title: 'iKuuu Cookie 已失效',
      body: summary + '\n点这里重新登录一次，Cookie 会自动续上。',
      action: { type: 'openUrl', url: LOGIN_URL },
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
    return buildWidget(title, resultLines, needLogin ? '#F5C26B' : '#C7D2E5');
  }
}
