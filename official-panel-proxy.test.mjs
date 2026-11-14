import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as clientRequest } from 'node:http';
import { createOfficialPanelProxy } from './official-panel-proxy.mjs';

const NODE = '127.0.0.1';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, NODE, () => resolve(server.address().port));
  });
}
function close(server) { return new Promise(resolve => server.close(() => resolve())); }
function requestApp(port, { method = 'POST', path = '/api/v1/test', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = clientRequest({ hostname: NODE, port, method, path, headers: { ...headers, ...(body && !headers['content-length'] ? { 'content-length': Buffer.byteLength(body) } : {}) } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.once('error', reject);
    if (body) req.end(body); else req.end();
  });
}

async function setup({ key = 'sk-synthetic', upstreamHandler, authenticateLocal = () => true } = {}) {
  const upstream = createServer(upstreamHandler);
  const upstreamPort = await listen(upstream);
  const settings = { panelURL: `http://${NODE}:${upstreamPort}/`, coreURL: `http://${NODE}:${upstreamPort}/`, userKey: key };
  const verificationFetch = async (url, init) => new Response(JSON.stringify({ code: 0, data: {
    valid: true, user: { user_id: 'user-1', display_name: 'Synthetic User', user_key: key },
  } }), { status: 200, headers: { 'content-type': 'application/json' } });
  const proxy = createOfficialPanelProxy({ getSettings: () => settings, fetch: verificationFetch, authenticateLocal });
  const app = createServer((req, res) => proxy.handle(req, res));
  const appPort = await listen(app);
  return { settings, proxy, upstream, app, upstreamPort, appPort, close: async () => { await close(app); await close(upstream); } };
}

test('localSession verifies only, returns opaque alias, and never exposes real key', async () => {
  let called;
  const settings = { panelURL: 'http://127.0.0.1:8438/', coreURL: 'http://127.0.0.1:8437/', userKey: 'sk-real-synthetic' };
  const proxy = createOfficialPanelProxy({
    getSettings: () => settings,
    fetch: async (url, init) => {
      called = { url, init, body: JSON.parse(init.body) };
      return new Response(JSON.stringify({ code: 0, data: { valid: true, user: { user_id: 'user-1', user_key: 'sk-real-synthetic' } } }), { status: 200 });
    },
    authenticateLocal: () => { throw new Error('must not authenticate browser request during verify'); },
  });
  const result = await proxy.localSession();
  assert.equal(result.ok, true);
  assert.equal(result.auth.instance_id, 'default');
  assert.match(result.auth.user_key, /^memory-desk-local-[0-9a-f]+$/);
  assert.equal(JSON.stringify(result).includes('sk-real-synthetic'), false);
  assert.equal(called.body.user_key, 'sk-real-synthetic');
  assert.equal(called.init.headers['x-tdai-user-key'], 'sk-real-synthetic');
});

test('proxy preserves method, status, cookies and raw IdP cookie while replacing alias only with guard/default instance', async t => {
  let observed;
  const env = await setup({ upstreamHandler: (req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      observed = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) };
      res.statusCode = 201;
      res.setHeader('set-cookie', ['session=one; Path=/', 'session=two; Path=/']);
      res.setHeader('content-type', 'text/plain');
      res.end('created');
    });
  }, authenticateLocal: req => req.headers.cookie === 'memory_desk=browser-ok' });
  t.after(env.close);
  const session = await env.proxy.localSession();
  const result = await requestApp(env.appPort, {
    method: 'PUT', path: '/api/v1/resource?id=1',
    headers: {
      cookie: 'memory_desk=browser-ok',
      'x-tdai-user-key': session.auth.user_key,
      'x-tdai-service-id': 'default',
      'x-idp-cookie': 'idp-real-cookie',
    }, body: 'payload',
  });
  assert.equal(result.status, 201);
  assert.equal(result.body.toString(), 'created');
  assert.deepEqual(result.headers['set-cookie'], ['session=one; Path=/', 'session=two; Path=/']);
  assert.equal(observed.method, 'PUT');
  assert.equal(observed.url, '/api/v1/resource?id=1');
  assert.equal(observed.headers['x-tdai-user-key'], 'sk-synthetic');
  assert.equal(observed.headers['x-idp-cookie'], 'idp-real-cookie');
  assert.equal(observed.headers.host, `${NODE}:${env.upstreamPort}`);
});

test('proxy forwards non-alias credentials unchanged and rejects alias without cookie/default instance', async t => {
  let hits = 0;
  const env = await setup({ upstreamHandler: (req, res) => { hits++; res.end('ok'); }, authenticateLocal: () => false });
  t.after(env.close);
  const raw = await requestApp(env.appPort, { headers: { 'x-tdai-user-key': 'sk-other', 'x-tdai-service-id': 'default', cookie: 'unrelated=1' } });
  assert.equal(raw.status, 200);
  assert.equal(hits, 1);
  const session = await env.proxy.localSession();
  const noCookie = await requestApp(env.appPort, { headers: { 'x-tdai-user-key': session.auth.user_key, 'x-tdai-service-id': 'default' } });
  assert.equal(noCookie.status, 401);
  const wrongInstance = await requestApp(env.appPort, { headers: { 'x-tdai-user-key': session.auth.user_key, 'x-tdai-service-id': 'other', cookie: 'memory_desk=ok' } });
  assert.equal(wrongInstance.status, 401);
  assert.equal(hits, 1);
});

test('proxy rejects credential rotation before alias replacement', async t => {
  const env = await setup({ upstreamHandler: (req, res) => res.end('should-not-forward') });
  t.after(env.close);
  const session = await env.proxy.localSession();
  env.settings.userKey = 'sk-rotated';
  const result = await requestApp(env.appPort, { headers: {
    'x-tdai-user-key': session.auth.user_key, 'x-tdai-service-id': 'default', cookie: 'memory_desk=ok',
  } });
  assert.equal(result.status, 401);
  assert.match(result.body.toString(), /LOCAL_AUTH_REQUIRED/);
});

test('proxy accepts multipart-like uploads above 512K and forwards 2MiB+ SSE responses', async t => {
  const upload = Buffer.alloc(600 * 1024, 0x61);
  const large = Buffer.alloc(2 * 1024 * 1024 + 17, 0x62);
  const env = await setup({ upstreamHandler: (req, res) => {
    if (req.url === '/api/v1/upload') {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => { res.statusCode = 202; res.end(String(Buffer.concat(chunks).length)); });
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: start\n\n');
    res.end(large);
  }});
  t.after(env.close);
  const uploaded = await requestApp(env.appPort, { path: '/api/v1/upload', headers: { 'content-type': 'multipart/form-data; boundary=x' }, body: upload });
  assert.equal(uploaded.status, 202);
  assert.equal(uploaded.body.toString(), String(upload.length));
  const streamed = await requestApp(env.appPort, { path: '/api/v1/events', headers: { accept: 'text/event-stream' } });
  assert.equal(streamed.status, 200);
  assert.equal(streamed.headers['content-type'], 'text/event-stream');
  assert.equal(streamed.body.length, Buffer.byteLength('event: start\n\n') + large.length);
});
