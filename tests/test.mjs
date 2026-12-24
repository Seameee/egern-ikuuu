import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = '/var/minis/workspace/egern-ikuuu';
fs.mkdirSync('/tmp/ikuuu-test', { recursive: true });
fs.writeFileSync('/tmp/ikuuu-test/capture.mjs', fs.readFileSync(path.join(root, 'scripts/ikuuu-capture.js'), 'utf8'));
fs.writeFileSync('/tmp/ikuuu-test/checkin.mjs', fs.readFileSync(path.join(root, 'scripts/ikuuu-checkin.js'), 'utf8'));
const capture = (await import(pathToFileURL('/tmp/ikuuu-test/capture.mjs'))).default;
const checkin = (await import(pathToFileURL('/tmp/ikuuu-test/checkin.mjs'))).default;

let passed = 0;
function assert(cond, msg) {
  if (!cond) {
    console.error('FAIL:', msg);
    process.exitCode = 1;
  } else {
    passed += 1;
    console.log('ok  -', msg);
  }
}

function makeStore(initial = {}) {
  const data = JSON.parse(JSON.stringify(initial));
  return {
    data,
    getJSON: (k) => (k in data ? JSON.parse(JSON.stringify(data[k])) : null),
    setJSON: (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); },
  };
}

// 模拟 ikuuu.eu 域名发布页
function domainPage(urls) {
  const objs = urls
    .filter((u) => !u.commented)
    .map((u) => `{\n                url: '${u.url}',\n                name: '${u.url.replace(/^https?:\/\//, '').replace(/\/$/, '')}',\n                description: '${u.desc || ''}'\n            }`);
  const commented = urls
    .filter((u) => u.commented)
    .map((u) => `// {\n            //     url: '${u.url}',\n            //     name: 'x',\n            //     description: '${u.desc || ''}'\n            // },`);
  return `<!DOCTYPE html><html><body>
    <h1>iKuuuVPN 最新域名</h1>
    <script>
        // 域名配置
        const DOMAINS = [
            ${objs.join(',\n            ')},
            ${commented.join('\n            ')}
        ];
        const UPDATE_DATE = '2026-09-11';
    </script>
</body></html>`;
}

const DEFAULT_PAGE = domainPage([
  { url: 'https://ikuuu.top/', desc: '主要域名' },
  { url: 'https://ikuuu.pw/', desc: '备用域名 1' },
  { url: 'https://ikuuu.ch/', desc: '备用域名 2', commented: true },
]);

const jsonResp = (status, obj) => ({
  status,
  text: async () => (obj === undefined ? '' : JSON.stringify(obj)),
});

const htmlResp = (status, html) => ({ status, text: async () => html });

// ---------- capture tests ----------
{
  const notes = [];
  const store = makeStore();
  const headers = new Map();
  const ctx = {
    request: {
      url: 'https://ikuuu.top/user',
      headers: { get: (n) => headers.get(n.toLowerCase()) || null },
    },
    storage: store,
    notify: (o) => notes.push(o),
  };
  const future = Math.floor(Date.now() / 1000) + 3600 * 24 * 5;
  headers.set('cookie', `PHPSESSID=abc123; uid=42; email=alice%40example.com; key=xyz; ip=1.2.3.4; expire_in=${future}; session_version=0; ga=zzz`);
  headers.set('user-agent', 'UA-1');
  await capture(ctx);
  const acc = store.data.ikuuu_accounts;
  assert(acc && acc['alice@example.com'], 'capture stores account by decoded email');
  assert(acc['alice@example.com'].cookie.includes('PHPSESSID=abc123') && !acc['alice@example.com'].cookie.includes('ga='), 'capture keeps wanted cookie fields only');
  assert(acc['alice@example.com'].ua === 'UA-1' && acc['alice@example.com'].expireIn === future, 'capture stores ua and expireIn');
  assert(acc['alice@example.com'].host === 'ikuuu.top', 'capture stores source host');
  assert(notes.length === 1 && notes[0].title.includes('登录态'), 'first capture notifies once');

  let writes = 0;
  const origSet = store.setJSON;
  store.setJSON = (k, v) => { writes += 1; origSet(k, v); };
  await capture(ctx);
  assert(writes === 0 && notes.length === 1, 'repeat capture is a no-op');

  // www. host normalized
  ctx.request.url = 'https://www.ikuuu.pw/dashboard';
  headers.set('user-agent', 'UA-2');
  await capture(ctx);
  assert(store.data.ikuuu_accounts['alice@example.com'].host === 'ikuuu.pw', 'www prefix stripped from host');
  assert(store.data.ikuuu_accounts['alice@example.com'].ua === 'UA-2', 'ua updated when changed');

  // expired cookie from browser must not overwrite valid one
  const past = Math.floor(Date.now() / 1000) - 100;
  ctx.request.url = 'https://ikuuu.top/user';
  headers.set('cookie', `PHPSESSID=old; uid=42; email=alice%40example.com; key=old; expire_in=${past}`);
  const before = store.data.ikuuu_accounts['alice@example.com'].cookie;
  await capture(ctx);
  assert(store.data.ikuuu_accounts['alice@example.com'].cookie === before, 'expired browser cookie does not overwrite valid one');

  // newer login replaces
  headers.set('cookie', `PHPSESSID=new; uid=42; email=alice%40example.com; key=newkey; expire_in=${future - 1000}`);
  await capture(ctx);
  const cur = store.data.ikuuu_accounts['alice@example.com'];
  assert(cur.cookie.includes('PHPSESSID=new') && cur.expireIn === future - 1000, 'newer login overwrites cookie');
  assert(notes.length === 1, 'update does not re-notify');

  // missing key ignored
  headers.set('cookie', 'PHPSESSID=onlysession; email=bob%40example.com');
  await capture(ctx);
  assert(Object.keys(store.data.ikuuu_accounts).length === 1, 'cookie without key is ignored');

  // missing cookie safe
  headers.delete('cookie');
  await capture(ctx);
  assert(true, 'missing cookie header is safe');
}

// ---------- checkin tests ----------
function makeCtx(opts = {}) {
  const {
    accounts = null,
    cron = '17 7 * * *',
    posts = () => jsonResp(200, { ret: 1, msg: '签到成功' }),
    gets = () => htmlResp(200, DEFAULT_PAGE),
    cache = null,
  } = opts;
  const initial = {};
  if (accounts) initial.ikuuu_accounts = accounts;
  if (cache) initial.ikuuu_domains = cache;
  const store = makeStore(initial);
  const notes = [];
  const getCalls = [];
  const postCalls = [];
  const ctx = {
    cron,
    storage: store,
    notify: (o) => notes.push(o),
    http: {
      get: async (url, options) => {
        getCalls.push({ url, options });
        return gets(url, options);
      },
      post: async (url, options) => {
        const entry = { url, options };
        postCalls.push(entry);
        return posts(url, options, entry);
      },
    },
  };
  return { ctx, store, notes, getCalls, postCalls };
}

const account = (over = {}) => Object.assign({
  cookie: 'PHPSESSID=abc123; uid=42; email=alice%40example.com; key=xyz; expire_in=9999999999',
  ua: 'UA-SAVED',
  host: 'ikuuu.top',
  expireIn: 9999999999,
  updatedAt: Date.now(),
}, over);

const baseAccounts = () => ({ 'alice@example.com': account() });

{
  // 1. default: resolve from ikuuu.eu, posts to resolved primary
  let { ctx, store, notes, getCalls, postCalls } = makeCtx({ accounts: baseAccounts() });
  await checkin(ctx);
  assert(getCalls.length === 1 && getCalls[0].url === 'https://ikuuu.eu/', 'fetches latest domain list from ikuuu.eu');
  assert(postCalls.length === 1 && postCalls[0].url === 'https://ikuuu.top/user/checkin', 'posts checkin to resolved primary domain');
  assert(postCalls[0].options.headers.origin === 'https://ikuuu.top' && postCalls[0].options.headers.referer === 'https://ikuuu.top/user', 'origin/referer follow resolved domain');
  assert(postCalls[0].options.headers.cookie.includes('PHPSESSID=abc123'), 'sends stored cookie');
  assert(postCalls[0].options.headers['user-agent'] === 'UA-SAVED', 'replays saved UA');
  assert(postCalls[0].options.redirect === 'manual', 'uses manual redirect to detect login redirect');
  assert(notes.length === 1 && notes[0].title === 'iKuuu 签到完成', 'success notifies');
  assert(store.data.ikuuu_accounts['alice@example.com'].lastResult.includes('✅'), 'stores last result');
  assert(store.data.ikuuu_last_checkin.domainSource === 'https://ikuuu.eu/', 'records domain source');
  assert(store.data.ikuuu_domains.list[0] === 'https://ikuuu.top', 'caches resolved domain list');
  assert(!store.data.ikuuu_domains.list.some((u) => u.includes('ikuuu.ch')), 'ignores commented-out domains');
}

// 2. new latest domain on info page is used, not hardcoded top
{
  const page = domainPage([
    { url: 'https://ikuuu.xyz/', desc: '主要域名' },
    { url: 'https://ikuuu.top/', desc: '备用域名 1' },
  ]);
  const { ctx, notes, postCalls } = makeCtx({
    accounts: baseAccounts(),
    gets: () => htmlResp(200, page),
  });
  await checkin(ctx);
  assert(postCalls[0].url === 'https://ikuuu.xyz/user/checkin', 'uses new latest domain from ikuuu.eu instead of fixed top');
  assert(notes[0].title === 'iKuuu 签到完成', 'new-domain checkin succeeds');
}

// 3. primary network error falls back to backup domain
{
  const { ctx, notes, postCalls } = makeCtx({
    accounts: baseAccounts(),
    posts: (url) => {
      if (url.startsWith('https://ikuuu.top/')) throw new Error('timeout');
      return jsonResp(200, { ret: 1, msg: '签到成功' });
    },
  });
  await checkin(ctx);
  assert(postCalls.length === 2 && postCalls[0].url.startsWith('https://ikuuu.top/') && postCalls[1].url === 'https://ikuuu.pw/user/checkin', 'falls back to backup domain on network error');
  assert(notes[0].title === 'iKuuu 签到完成', 'backup domain success notifies');
  assert(ctx.storage.getJSON('ikuuu_accounts')['alice@example.com'].lastDomain === 'ikuuu.pw', 'records domain used');
}

// 4. primary expired (302) but cookie works on backup
{
  const { ctx, notes, postCalls } = makeCtx({
    accounts: baseAccounts(),
    posts: (url) => (url.startsWith('https://ikuuu.top/') ? jsonResp(302) : jsonResp(200, { ret: 1, msg: '签到成功' })),
  });
  await checkin(ctx);
  assert(postCalls.length === 2, 'tries backup when primary reports expired');
  assert(notes[0].title === 'iKuuu 签到完成', 'successful backup beats primary 302');
}

// 5. all domains expired => re-login notification with resolved login URL
{
  const page = domainPage([{ url: 'https://ikuuu.pw/', desc: '主要域名' }, { url: 'https://ikuuu.top/', desc: '备用' }]);
  const { ctx, notes, postCalls } = makeCtx({
    accounts: baseAccounts(),
    gets: () => htmlResp(200, page),
    posts: () => jsonResp(302),
  });
  await checkin(ctx);
  assert(postCalls.length === 2, 'tries all resolved domains before declaring expiry');
  assert(notes[0].title === 'iKuuu Cookie 已失效' && notes[0].action.url === 'https://ikuuu.pw/auth/login', 'expiry opens resolved primary login page');
}

// 6. already checked in counts as success
{
  const { ctx, notes } = makeCtx({
    accounts: baseAccounts(),
    posts: () => jsonResp(200, { ret: 0, msg: '您今天已经签到过了' }),
  });
  await checkin(ctx);
  assert(notes[0].title === 'iKuuu 签到完成', 'already-checked-in counts as success');
}

// 7. JSON login-required msg expiry
{
  const { ctx, notes } = makeCtx({
    accounts: baseAccounts(),
    posts: () => jsonResp(200, { ret: 0, msg: '请先登录' }),
  });
  await checkin(ctx);
  assert(notes[0].title === 'iKuuu Cookie 已失效', 'login-required msg triggers re-login notification');
}

// 8. HTML login page expiry
{
  const { ctx, notes } = makeCtx({
    accounts: baseAccounts(),
    posts: () => ({ status: 200, text: async () => '<html><title>登录</title></html>' }),
  });
  await checkin(ctx);
  assert(notes[0].title === 'iKuuu Cookie 已失效', 'non-JSON login page triggers re-login');
}

// 9. http 500 / generic failure
{
  const { ctx, notes, postCalls } = makeCtx({
    accounts: baseAccounts(),
    posts: () => ({ status: 500, text: async () => 'error' }),
  });
  await checkin(ctx);
  assert(postCalls.length === 2, 'retries backup on 500');
  assert(notes[0].title === 'iKuuu 签到异常', 'http 500 reports failure');
}

// 10. resolver fallback: eu fails -> one works
{
  const page = domainPage([{ url: 'https://ikuuu.latest/', desc: '主要域名' }]);
  const { ctx, postCalls, store } = makeCtx({
    accounts: baseAccounts(),
    gets: (url) => {
      if (url === 'https://ikuuu.eu/') throw new Error('blocked');
      return htmlResp(200, page);
    },
  });
  await checkin(ctx);
  assert(postCalls[0].url === 'https://ikuuu.latest/user/checkin', 'falls back to ikuuu.one page when eu fails');
  assert(store.data.ikuuu_last_checkin.domainSource === 'https://ikuuu.one/', 'records fallback source');
}

// 11. resolver returns no domains -> cached list used
{
  const { ctx, postCalls } = makeCtx({
    accounts: baseAccounts(),
    gets: () => htmlResp(200, '<html>no domain info</html>'),
    cache: { list: ['https://ikuuu.cached'], source: 'https://ikuuu.eu/', at: Date.now() },
  });
  await checkin(ctx);
  assert(postCalls[0].url === 'https://ikuuu.cached/user/checkin', 'uses cached domain list when parsing fails');
}

// 12. no cache + resolver failed -> built-in fallback
{
  const { ctx, postCalls } = makeCtx({
    accounts: baseAccounts(),
    gets: () => { throw new Error('offline'); },
  });
  await checkin(ctx);
  assert(postCalls[0].url === 'https://ikuuu.top/user/checkin', 'built-in fallback domain used when nothing resolves');
}

// 13. captured host appended as last-resort candidate
{
  const { ctx, postCalls, notes } = makeCtx({
    accounts: { 'alice@example.com': account({ host: 'ikuuu.ch' }) },
    posts: (url) => (url.includes('ikuuu.ch') ? jsonResp(200, { ret: 1, msg: '签到成功' }) : jsonResp(302)),
  });
  await checkin(ctx);
  assert(postCalls.map((c) => c.url).join('|') === 'https://ikuuu.top/user/checkin|https://ikuuu.pw/user/checkin|https://ikuuu.ch/user/checkin', 'captured host tried after resolved domains');
  assert(notes[0].title === 'iKuuu 签到完成', 'captured-host fallback succeeds');
}

// 14. generic without accounts returns widget + resolved login link
{
  const { ctx, notes, getCalls } = makeCtx({ accounts: null, cron: null });
  const w = await checkin(ctx);
  assert(getCalls.length === 1, 'resolves domain even with no accounts');
  assert(w && w.type === 'widget' && Array.isArray(w.children), 'generic without accounts returns widget');
  assert(notes[0].title === 'iKuuu · 尚未登录', 'no accounts notification');
  assert(notes[0].action.url === 'https://ikuuu.top/auth/login' && w.url === 'https://ikuuu.top/auth/login', 'login links use resolved domain');
}

// 15. multi-account + partial expiry + widget preview
{
  const page = domainPage([{ url: 'https://ikuuu.latest/', desc: '主要域名' }]);
  const { ctx, notes, postCalls } = makeCtx({
    accounts: {
      ...baseAccounts(),
      'bob@example.com': account({ cookie: 'PHPSESSID=zzz; key=yyy', host: 'ikuuu.top' }),
    },
    cron: null,
    gets: () => htmlResp(200, page),
    posts: (url, opts) => {
      const c = opts.headers.cookie;
      return c.includes('abc123') ? jsonResp(200, { ret: 1, msg: '签到成功' }) : jsonResp(302);
    },
  });
  const w = await checkin(ctx);
  assert(w && w.type === 'widget', 'generic returns widget');
  assert(postCalls.length === 3, 'alice succeeds on 1st domain + bob tried 2 domains (resolved + captured host)');
  assert(notes[0].title === 'iKuuu Cookie 已失效' && notes[0].body.includes('⚠️'), 'partial expiry triggers re-login notify');
  assert(notes[0].body.includes('✅') && notes[0].body.includes('a***e@example.com') && !notes[0].body.includes('alice@example.com'), 'email is masked in notifications');
  assert(notes[0].action.url === 'https://ikuuu.latest/auth/login', 'partial expiry login link uses latest domain');
  assert(w.children.every((c) => ['text', 'image', 'stack', 'spacer', 'date'].includes(c.type)), 'widget children are valid DSL nodes');
}

// ---------- domain sync (GitHub Actions) tests ----------
{
  const sync = await import(pathToFileURL(path.join(root, 'scripts/sync-domains.mjs')).href);
  const yamlNow = fs.readFileSync(path.join(root, 'ikuuu-checkin.yaml'), 'utf8');

  const list = sync.parseDomainList(
    domainPage([
      { url: 'https://ikuuu.top/', desc: '主要域名' },
      { url: 'https://ikuuu.pw/', desc: '备用域名 1' },
      { url: 'https://ikuuu.ch/', desc: '备用域名 2', commented: true },
    ])
  );
  assert(list.join(',') === 'https://ikuuu.top,https://ikuuu.pw', 'sync parser matches checkin parser (comments ignored)');

  const hosts = sync.buildHostnames(['https://ikuuu.top', 'https://ikuuu.newtld']);
  assert(
    hosts.includes('ikuuu.newtld') && hosts.includes('www.ikuuu.newtld') && hosts.includes('ikuuu.ch'),
    'sync hostnames keep known domains and add new suffix + www'
  );
  assert(new Set(hosts).size === hosts.length, 'sync hostnames are deduped');

  const updated = sync.syncYaml(yamlNow, ['https://ikuuu.top', 'https://ikuuu.newtld']);
  assert(updated.includes('    - ikuuu.newtld\n') && updated.includes('    - www.ikuuu.newtld\n'), 'syncYaml inserts new domain into mitm hostnames');
  assert(updated.includes('# domain-sync:start') && updated.includes('# domain-sync:end'), 'sync YAML keeps markers');
  assert(updated === sync.syncYaml(updated, ['https://ikuuu.top', 'https://ikuuu.newtld']), 'syncYaml is idempotent');
  assert(updated.includes("match: '^https?://(www\\.)?ikuuu\\.[a-z0-9-]+(\\.[a-z0-9-]+)*/'"), 'syncYaml leaves generic match regex untouched');

  const same = sync.syncYaml(yamlNow, ['https://ikuuu.top', 'https://ikuuu.pw']);
  assert(same === yamlNow, 'current YAML matches live sync output for top/pw');
  assert(yamlNow.includes('ikuuu\\.(top|pw|ch|one|eu)') === false, 'YAML match regex is no longer limited to fixed suffixes');

  let threw = false;
  try {
    sync.syncYaml('name: x\n', ['https://ikuuu.top']);
  } catch (e) {
    threw = true;
  }
  assert(threw, 'syncYaml errors when markers are missing');
}

console.log(process.exitCode ? `TESTS FAILED` : `ALL TESTS PASSED (${passed} assertions)`);
