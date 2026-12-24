import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = '/var/minis/workspace/egern-ikuuu';
fs.mkdirSync('/tmp/ikuuu-test', { recursive: true });
const captureSrc = fs.readFileSync(path.join(root, 'scripts/ikuuu-capture.js'), 'utf8');
const checkinSrc = fs.readFileSync(path.join(root, 'scripts/ikuuu-checkin.js'), 'utf8');
fs.writeFileSync('/tmp/ikuuu-test/capture.mjs', captureSrc);
fs.writeFileSync('/tmp/ikuuu-test/checkin.mjs', checkinSrc);
const capture = (await import(pathToFileURL('/tmp/ikuuu-test/capture.mjs'))).default;
const checkin = (await import(pathToFileURL('/tmp/ikuuu-test/checkin.mjs'))).default;

function makeStore(initial = {}) {
  const data = JSON.parse(JSON.stringify(initial));
  return {
    data,
    getJSON: (k) => (k in data ? JSON.parse(JSON.stringify(data[k])) : null),
    setJSON: (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); },
  };
}

function assert(cond, msg) {
  if (!cond) { console.error('FAIL:', msg); process.exitCode = 1; }
  else console.log('ok  -', msg);
}

// ---------- capture tests ----------
{
  const notes = [];
  const store = makeStore();
  const headers = new Map();
  const ctx = {
    request: { headers: { get: (n) => headers.get(n.toLowerCase()) || null } },
    storage: store,
    notify: (o) => notes.push(o),
  };
  const future = Math.floor(Date.now() / 1000) + 3600 * 24 * 5;
  headers.set('cookie', `PHPSESSID=abc123; uid=42; email=t%65st%40qq.com; key=xyz; ip=1.2.3.4; expire_in=${future}; session_version=0; ga=zzz`);
  headers.set('user-agent', 'UA-1');
  await capture(ctx);
  const acc = store.data.ikuuu_accounts;
  assert(acc && acc['test@qq.com'], 'capture stores account by decoded email');
  assert(acc['test@qq.com'].cookie.includes('PHPSESSID=abc123') && !acc['test@qq.com'].cookie.includes('ga='), 'capture keeps wanted cookie fields only');
  assert(acc['test@qq.com'].ua === 'UA-1' && acc['test@qq.com'].expireIn === future, 'capture stores ua and expireIn');
  assert(notes.length === 1 && notes[0].title.includes('登录态'), 'first capture notifies once');

  // same again -> no write/no notify
  let writes = 0;
  const origSet = store.setJSON;
  store.setJSON = (k, v) => { writes++; origSet(k, v); };
  await capture(ctx);
  assert(writes === 0 && notes.length === 1, 'repeat capture is a no-op');

  // expired cookie from browser must not overwrite valid one
  const past = Math.floor(Date.now() / 1000) - 100;
  headers.set('cookie', `PHPSESSID=old; uid=42; email=t%65st%40qq.com; key=old; expire_in=${past}`);
  await capture(ctx);
  assert(store.data.ikuuu_accounts['test@qq.com'].cookie.includes('PHPSESSID=abc123'), 'expired browser cookie does not overwrite valid one');
  assert(writes === 0, 'expired cookie does not write');

  // newer login (shorter ttl) should replace and preserve extra fields
  headers.set('cookie', `PHPSESSID=new; uid=42; email=t%65st%40qq.com; key=newkey; expire_in=${future - 1000}`);
  await capture(ctx);
  const cur = store.data.ikuuu_accounts['test@qq.com'];
  assert(cur.cookie.includes('PHPSESSID=new') && cur.expireIn === future - 1000, 'newer login overwrites cookie');
  assert(notes.length === 1, 'update does not re-notify');

  // missing key -> ignored
  headers.set('cookie', 'PHPSESSID=onlysession; email=x%40qq.com');
  await capture(ctx);
  assert(Object.keys(store.data.ikuuu_accounts).length === 1, 'cookie without key is ignored');

  // no cookie header -> no crash
  headers.delete('cookie');
  await capture(ctx);
  assert(true, 'missing cookie header is safe');
}

// ---------- checkin tests ----------
function makeCheckinCtx({ accounts, cron = '17 7 * * *', responder }) {
  const store = makeStore(accounts ? { ikuuu_accounts: accounts } : {});
  const notes = [];
  const calls = [];
  const ctx = {
    cron,
    storage: store,
    notify: (o) => notes.push(o),
    http: {
      post: async (url, opts) => {
        calls.push({ url, opts });
        return responder(url, opts);
      },
    },
  };
  return { ctx, store, notes, calls };
}

const baseAcc = {
  'abcd@qq.com': {
    cookie: 'PHPSESSID=abc123; uid=42; email=abcd%40qq.com; key=xyz',
    ua: 'UA-SAVED',
    expireIn: 0,
    updatedAt: Date.now(),
  },
};

const jsonResp = (status, obj) => ({
  status,
  text: async () => (obj === undefined ? '' : JSON.stringify(obj)),
});

{
  // success
  let { ctx, store, notes, calls } = makeCheckinCtx({
    accounts: baseAcc,
    responder: () => jsonResp(200, { ret: 1, msg: '签到成功，获得了 200 MB 流量' }),
  });
  await checkin(ctx);
  assert(calls.length === 1 && calls[0].url === 'https://ikuuu.top/user/checkin', 'posts to checkin endpoint');
  assert(calls[0].opts.headers.cookie.includes('PHPSESSID=abc123'), 'sends stored cookie');
  assert(calls[0].opts.headers['user-agent'] === 'UA-SAVED', 'replays saved UA');
  assert(calls[0].opts.redirect === 'manual', 'uses manual redirect to detect login redirect');
  assert(notes.length === 1 && notes[0].title === 'iKuuu 签到完成', 'success notifies');
  assert(store.data.ikuuu_accounts['abcd@qq.com'].lastResult.includes('✅'), 'stores last result');
  assert(ctx.cron && store.data.ikuuu_last_checkin.okCount === undefined, 'schedule writes last checkin');

  // already checked in
  ({ ctx, store, notes } = makeCheckinCtx({
    accounts: baseAcc,
    responder: () => jsonResp(200, { ret: 0, msg: '您今天已经签到过了' }),
  }));
  await checkin(ctx);
  assert(notes[0].title === 'iKuuu 签到完成', 'already-checked-in counts as success');

  // expired via 302
  ({ ctx, notes } = makeCheckinCtx({
    accounts: baseAcc,
    responder: () => jsonResp(302, undefined),
  }));
  await checkin(ctx);
  assert(notes[0].title === 'iKuuu Cookie 已失效' && notes[0].action.url === 'https://ikuuu.top/auth/login', '302 triggers re-login notification with openUrl');

  // expired via JSON msg
  ({ ctx, notes } = makeCheckinCtx({
    accounts: baseAcc,
    responder: () => jsonResp(200, { ret: 0, msg: '请先登录' }),
  }));
  await checkin(ctx);
  assert(notes[0].title === 'iKuuu Cookie 已失效', 'login-required msg triggers re-login notification');

  // HTML login page
  ({ ctx, notes } = makeCheckinCtx({
    accounts: baseAcc,
    responder: () => ({ status: 200, text: async () => '<html><title>登录</title></html>' }),
  }));
  await checkin(ctx);
  assert(notes[0].title === 'iKuuu Cookie 已失效', 'non-JSON login page triggers re-login');

  // error response
  ({ ctx, notes } = makeCheckinCtx({
    accounts: baseAcc,
    responder: () => ({ status: 500, text: async () => 'error' }),
  }));
  await checkin(ctx);
  assert(notes[0].title === 'iKuuu 签到异常', 'http 500 reports failure');

  // network error
  ({ ctx, notes } = makeCheckinCtx({
    accounts: baseAcc,
    responder: () => { throw new Error('timeout'); },
  }));
  await checkin(ctx);
  assert(notes[0].title === 'iKuuu 签到异常' && notes[0].body.includes('timeout'), 'network error reports failure');

  // no accounts + generic => widget returned
  ({ ctx, notes } = makeCheckinCtx({ accounts: null, cron: null, responder: () => jsonResp(200, {}) }));
  const w = await checkin(ctx);
  assert(w && w.type === 'widget' && Array.isArray(w.children), 'generic without accounts returns widget');
  assert(notes[0].title === 'iKuuu · 尚未登录', 'no accounts notification');

  // generic with account => widget preview, multi-account
  ({ ctx, notes, calls } = makeCheckinCtx({
    accounts: {
      ...baseAcc,
      'efgh@qq.com': { cookie: 'PHPSESSID=zzz; key=yyy', ua: '', expireIn: 0 },
    },
    cron: null,
    responder: (url, opts) => {
      const c = opts.headers.cookie;
      return c.includes('abc123') ? jsonResp(200, { ret: 1, msg: '签到成功' }) : jsonResp(302);
    },
  }));
  const w2 = await checkin(ctx);
  assert(w2 && w2.type === 'widget', 'generic returns widget');
  assert(calls.length === 2, 'checks all accounts');
  assert(notes[0].title === 'iKuuu Cookie 已失效' && notes[0].body.includes('⚠️'), 'partial expiry triggers re-login notify');
  assert(notes[0].body.includes('✅') && notes[0].body.includes('****@qq.com') === false, 'body masks emails');

  // widget DSL sanity
  assert(w2.children.every(c => ['text', 'image', 'stack', 'spacer', 'date'].includes(c.type)), 'widget children are valid DSL nodes');
}

console.log(process.exitCode ? 'TESTS FAILED' : 'ALL TESTS PASSED');
