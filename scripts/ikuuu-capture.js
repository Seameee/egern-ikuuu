// iKuuu 登录态自动捕获（Egern http_request 脚本）
//
// 作用：你在手机浏览器里正常打开 ikuuu.top 登录（极验验证码手动点一下）后，
// 浏览器发出的请求里都会带上完整登录 Cookie，这里把它自动存进 Egern 本地存储，
// 每天定时签到脚本直接复用 —— 不需要手动复制粘贴 Cookie。
//
// 支持多账号：不同账号登录时会按 email 分别保存在 ikuuu_accounts 里。
// 签到接口逻辑参考：https://github.com/qqhsx/sign_ikuuu

const STORAGE_KEY = 'ikuuu_accounts';
const WANTED = ['PHPSESSID', 'uid', 'email', 'key', 'ip', 'expire_in', 'session_version'];

function parseCookies(header) {
  const map = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key) map[key] = part.slice(idx + 1).trim();
  }
  return map;
}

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

export default async function (ctx) {
  try {
    const cookieHeader = ctx.request.headers.get('cookie');
    if (!cookieHeader) return;

    const map = parseCookies(cookieHeader);
    // 必须是已登录的 Cookie（PHPSESSID + key 是签到接口认的两个字段）
    if (!map.PHPSESSID || !map.key) return;

    const parts = [];
    for (const key of WANTED) {
      if (map[key] !== undefined) parts.push(`${key}=${map[key]}`);
    }
    const cookie = parts.join('; ');

    let email = 'unknown';
    try {
      email = decodeURIComponent(map.email || '') || 'unknown';
    } catch (e) {
      email = map.email || 'unknown';
    }

    // expire_in 是秒级 unix 时间戳（没有该字段时为 0，不判断）
    const expireIn = Number(map.expire_in) || 0;
    const nowSec = Math.floor(Date.now() / 1000);
    const ua = ctx.request.headers.get('user-agent') || '';

    // 记录捕获来源域名（去掉 www.），签到脚本在按最新域名请求失败时可用它兜底
    let host = '';
    const urlM = /^https?:\/\/([^/:]+)/i.exec(String(ctx.request.url || ''));
    if (urlM) host = urlM[1].toLowerCase().replace(/^www\./, '');

    const accounts = ctx.storage.getJSON(STORAGE_KEY) || {};
    const prev = accounts[email];

    // 浏览器里残留的已过期 Cookie 不写入，避免盖掉可用的会话
    if (expireIn > 0 && expireIn <= nowSec) {
      if (prev && prev.cookie !== cookie) return;
    }

    // 内容没有变化就不写存储
    if (prev && prev.cookie === cookie && prev.ua === ua && prev.host === host) return;

    accounts[email] = Object.assign({}, prev || {}, {
      cookie: cookie,
      ua: ua,
      host: host,
      expireIn: expireIn,
      updatedAt: Date.now(),
    });
    ctx.storage.setJSON(STORAGE_KEY, accounts);

    // 首次捕获到某个账号时提示一次，之后静默
    if (!prev) {
      ctx.notify({
        title: 'iKuuu 登录态已保存',
        body: `已捕获 ${maskEmail(email)} 的 Cookie，之后每天会自动签到；失效时会通知你重新登录。`,
      });
    }
  } catch (e) {
    // 捕获脚本任何异常都不能影响正常上网
  }
}
