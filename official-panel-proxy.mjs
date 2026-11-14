// Native Node 24. The caller owns Host/Origin checks and the cookie+CSRF guard
// around localSession(). Ordinary official requests retain their own auth flow.
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { open } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { Transform } from 'node:stream';

const REQUEST_LIMIT = 64 * 1024 * 1024;
const VERIFY_LIMIT = 1024 * 1024;
const CREDENTIAL_LIMIT = 16 * 1024;
const TIMEOUT = 5 * 60 * 1000;
const ALIAS_PREFIX = 'memory-desk-local-';
const VERIFY_PATH = '/api/v1/meta/auth/verify';
const HOP_HEADERS = new Set(['connection', 'keep-alive', 'proxy-connection',
  'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
const PUBLIC_USER_FIELDS = ['user_id', 'auth_provider', 'external_id', 'username',
  'display_name', 'email', 'status', 'created_at', 'updated_at', 'user_type'];
const ERRORS = {
  INVALID_INPUT: [400, 'Invalid proxy configuration.'],
  INVALID_URL: [502, 'Invalid upstream address.'],
  INVALID_REQUEST: [400, 'Invalid official API request.'],
  CREDENTIAL_ERROR: [401, 'Local credential is unavailable.'],
  LOCAL_AUTH_REQUIRED: [401, 'Local authentication is required.'],
  AUTH_FAILED: [401, 'Local identity verification failed.'],
  PAYLOAD_TOO_LARGE: [413, 'Request body exceeds the permitted size.'],
  UPSTREAM_UNAVAILABLE: [502, 'Official service is unavailable.'],
  UPSTREAM_TIMEOUT: [504, 'Official service request timed out.'],
};
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const failure = code => Object.assign(new Error(ERRORS[code][1]), { code, status: ERRORS[code][0] });
const digest = key => createHash('sha256').update(key).digest('hex');

function serviceURL(value) {
  let url;
  try { url = new URL(value); } catch { throw failure('INVALID_URL'); }
  if (typeof value !== 'string' || value.length > 2048 || /[\s\\]/.test(value) ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' &&
        ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw failure('INVALID_URL');
  }
  return url;
}

async function credential(settings) {
  let value, file;
  try {
    if (settings.userKeyFile) {
      file = await open(settings.userKeyFile, 'r');
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > CREDENTIAL_LIMIT) throw failure('CREDENTIAL_ERROR');
      // Read from the checked descriptor, bounded even if the file grows meanwhile.
      const buffer = Buffer.alloc(CREDENTIAL_LIMIT + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > CREDENTIAL_LIMIT) throw failure('CREDENTIAL_ERROR');
      value = buffer.subarray(0, length).toString('utf8').trim();
    } else {
      value = settings.userKey;
    }
    // Business keys are opaque; sk-mem... and future printable formats work.
    if (typeof value !== 'string' || !value || Buffer.byteLength(value) > CREDENTIAL_LIMIT ||
        /[^\x21-\x7e]/.test(value)) throw failure('CREDENTIAL_ERROR');
    return value;
  } catch { throw failure('CREDENTIAL_ERROR'); }
  finally { await file?.close().catch(() => {}); }
}

function publicUser(user, key) {
  if (!object(user) || typeof user.user_id !== 'string' || !user.user_id || user.user_id.includes(key)) {
    throw failure('AUTH_FAILED');
  }
  const result = {};
  for (const name of PUBLIC_USER_FIELDS) {
    if (Object.hasOwn(user, name) && typeof user[name] === 'string' && !user[name].includes(key)) {
      result[name] = user[name];
    }
  }
  return result;
}

function values(rawHeaders, name) {
  const result = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (rawHeaders[i].toLowerCase() === name) result.push(rawHeaders[i + 1]);
  }
  return result;
}
function hopHeaders(rawHeaders) {
  const excluded = new Set(HOP_HEADERS);
  for (const value of values(rawHeaders, 'connection')) {
    for (const token of value.split(',')) excluded.add(token.trim().toLowerCase());
  }
  return excluded;
}
function filteredHeaders(rawHeaders, excluded, replaceKey, buffered) {
  const result = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i].toLowerCase();
    if (excluded.has(name) || (buffered && name === 'content-length')) continue;
    result.push(rawHeaders[i], name === 'x-tdai-user-key' && replaceKey !== undefined ? replaceKey : rawHeaders[i + 1]);
  }
  return result;
}

// Unlike an async iterator, this does not destroy the incoming socket before a
// bounded-body error can be sent. The handler closes that connection after 413.
function readRequest(req, limit, signal) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const cleanup = () => {
      req.off('data', onData); req.off('end', onEnd); req.off('error', onError);
      signal.removeEventListener('abort', onAbort);
    };
    const onError = error => { cleanup(); req.pause(); reject(error); };
    const onAbort = () => onError(failure('UPSTREAM_UNAVAILABLE'));
    const onData = chunk => {
      size += chunk.length;
      if (size > limit) onError(failure('PAYLOAD_TOO_LARGE'));
      else chunks.push(chunk);
    };
    const onEnd = () => { cleanup(); resolve(Buffer.concat(chunks, size)); };
    if (signal.aborted) { onAbort(); return; }
    req.on('data', onData); req.once('end', onEnd); req.once('error', onError);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function readVerification(response) {
  if (!response.body?.getReader) throw failure('AUTH_FAILED');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > VERIFY_LIMIT) throw failure('AUTH_FAILED');
      chunks.push(Buffer.from(value));
    }
    try { return JSON.parse(Buffer.concat(chunks, size).toString('utf8')); }
    catch { throw failure('AUTH_FAILED'); }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function createOfficialPanelProxy({ getSettings, fetch: fetchFn = globalThis.fetch, authenticateLocal } = {}) {
  if (typeof getSettings !== 'function' || typeof fetchFn !== 'function' || typeof authenticateLocal !== 'function') {
    throw failure('INVALID_INPUT');
  }
  // No raw credential is cached. The alias survives repeated shortcut clicks for
  // the same identity, and expires on credential/origin/user changes or restart.
  let identity;
  async function settingsNow() {
    let settings;
    try { settings = await getSettings(); } catch { throw failure('INVALID_INPUT'); }
    if (!object(settings)) throw failure('INVALID_INPUT');
    return settings;
  }
  async function localSession() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT);
    timer.unref();
    let response;
    try {
      const settings = await settingsNow();
      const panel = serviceURL(settings.panelURL).origin;
      const core = serviceURL(settings.coreURL).origin;
      const key = await credential(settings), keyDigest = digest(key);
      if (identity && (identity.digest !== keyDigest || identity.panel !== panel || identity.core !== core)) identity = undefined;
      response = await fetchFn(core + '/v3/meta/auth/verify', {
        method: 'POST', redirect: 'error', signal: controller.signal,
        headers: { 'content-type': 'application/json', accept: 'application/json',
          'x-tdai-user-key': key, 'x-tdai-service-id': 'default' },
        body: JSON.stringify({ user_key: key }),
      });
      if (!response?.ok || response.redirected || (response.status >= 300 && response.status < 400)) throw failure('AUTH_FAILED');
      const envelope = await readVerification(response);
      if (envelope?.code !== 0 || envelope.data?.valid !== true) throw failure('AUTH_FAILED');
      const user = publicUser(envelope.data.user, key);
      // Rotation during verification must not issue a token for the old key.
      const current = await settingsNow();
      if (digest(await credential(current)) !== keyDigest || serviceURL(current.panelURL).origin !== panel ||
          serviceURL(current.coreURL).origin !== core) throw failure('AUTH_FAILED');
      if (!identity || identity.digest !== keyDigest || identity.userId !== user.user_id ||
          identity.panel !== panel || identity.core !== core) {
        identity = { alias: ALIAS_PREFIX + randomBytes(32).toString('hex'), digest: keyDigest, userId: user.user_id, panel, core };
      }
      return { ok: true, auth: { instance_id: 'default', instance_name: 'default', user_key: identity.alias, user } };
    } catch (error) {
      if (controller.signal.aborted) throw failure('UPSTREAM_TIMEOUT');
      throw failure(Object.hasOwn(ERRORS, error?.code) ? error.code : 'UPSTREAM_UNAVAILABLE');
    } finally {
      clearTimeout(timer);
      try { await response?.body?.cancel().catch(() => {}); } catch {}
    }
  }

  function handle(req, res) {
    return new Promise(resolve => {
      const controller = new AbortController();
      let upstream, upstreamResponse, meter, finished = false, failing = false;
      const timer = setTimeout(() => fail(failure('UPSTREAM_TIMEOUT')), TIMEOUT);
      timer.unref();
      const cleanup = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        controller.abort();
        req.off('aborted', disconnected); req.off('error', requestError);
        res.off('finish', cleanup); res.off('close', disconnected); res.off('error', disconnected);
        if (meter) { req.unpipe(meter); meter.unpipe(upstream); meter.destroy(); }
        upstreamResponse?.unpipe(res);
        upstreamResponse?.destroy();
        upstream?.destroy();
        if (failing && !req.complete) req.destroy();
        resolve();
      };
      const disconnected = () => cleanup();
      const requestError = () => fail(failure('UPSTREAM_UNAVAILABLE'));
      function fail(error) {
        if (finished || failing) return;
        failing = true;
        controller.abort();
        if (meter) { req.unpipe(meter); meter.unpipe(upstream); meter.destroy(); }
        upstreamResponse?.unpipe(res);
        upstreamResponse?.destroy();
        upstream?.destroy();
        if (res.destroyed || res.headersSent) { res.destroy(); cleanup(); return; }
        const safe = failure(Object.hasOwn(ERRORS, error?.code) ? error.code : 'UPSTREAM_UNAVAILABLE');
        const body = JSON.stringify({ ok: false, error: { code: safe.code, message: safe.message } });
        // A rejected upload must not leave an unbounded body draining in a job.
        res.shouldKeepAlive = false;
        for (const name of res.getHeaderNames()) res.removeHeader(name);
        res.writeHead(safe.status, { 'content-type': 'application/json; charset=utf-8',
          'content-length': Buffer.byteLength(body), 'cache-control': 'no-store', connection: 'close' });
        res.end(body);
      }
      req.once('aborted', disconnected); req.once('error', requestError);
      res.once('finish', cleanup); res.once('close', disconnected); res.once('error', disconnected);
      if (req.aborted || res.destroyed) { cleanup(); return; }
      const run = async () => {
        if (typeof req.url !== 'string' || !req.url.startsWith('/api/v1/') || /[\r\n#]/.test(req.url)) throw failure('INVALID_REQUEST');
        const settings = await settingsNow();
        if (controller.signal.aborted) return;
        const target = serviceURL(settings.panelURL);
        const rawHeaders = req.rawHeaders;
        const excluded = hopHeaders(rawHeaders);
        excluded.add('host'); // Node creates Host exclusively from the trusted target.
        const isVerify = req.url.split('?')[0] === VERIFY_PATH;
        const length = values(rawHeaders, 'content-length')[0];
        if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > (isVerify ? VERIFY_LIMIT : REQUEST_LIMIT))) {
          throw failure('PAYLOAD_TOO_LARGE');
        }
        let buffered, body;
        if (isVerify) {
          buffered = await readRequest(req, VERIFY_LIMIT, controller.signal);
          try { body = JSON.parse(buffered.toString('utf8')); } catch {} // Official BFF owns invalid JSON errors.
        }
        if (controller.signal.aborted) return;
        const keyHeaders = values(rawHeaders, 'x-tdai-user-key');
        const headerAlias = keyHeaders.some(value => value.startsWith(ALIAS_PREFIX));
        const bodyAlias = object(body) && typeof body.user_key === 'string' && body.user_key.startsWith(ALIAS_PREFIX);
        let replaceKey;
        if (headerAlias || bodyAlias) {
          const presentedIdentity = identity;
          const service = values(rawHeaders, 'x-tdai-service-id');
          if (!identity || service.length !== 1 || service[0] !== 'default' || excluded.has('x-tdai-service-id') ||
              (headerAlias && (keyHeaders.length !== 1 || keyHeaders[0] !== identity.alias)) ||
              (bodyAlias && body.user_key !== identity.alias)) throw failure('LOCAL_AUTH_REQUIRED');
          let authenticated = false;
          try { authenticated = (await authenticateLocal(req)) === true; } catch {}
          if (!authenticated || controller.signal.aborted) throw failure('LOCAL_AUTH_REQUIRED');
          // Always reopen the configured credential, including body-only resume.
          let key, current;
          try { current = await settingsNow(); key = await credential(current); }
          catch { throw failure('LOCAL_AUTH_REQUIRED'); }
          if (!identity || identity !== presentedIdentity || digest(key) !== identity.digest ||
              identity.panel !== target.origin || serviceURL(current.panelURL).origin !== target.origin ||
              identity.core !== serviceURL(current.coreURL).origin) {
            identity = undefined;
            throw failure('LOCAL_AUTH_REQUIRED');
          }
          if (headerAlias) replaceKey = key;
          if (bodyAlias) buffered = Buffer.from(JSON.stringify({ ...body, user_key: key }));
        }
        if (controller.signal.aborted) return;
        const headers = filteredHeaders(rawHeaders, excluded, replaceKey, isVerify);
        headers.push('Host', target.host);
        if (isVerify && (buffered.length || length !== undefined)) headers.push('Content-Length', String(buffered.length));
        const request = target.protocol === 'https:' ? httpsRequest : httpRequest;
        // No redirect following; even a 307 is returned to the browser verbatim.
        upstream = request(target, { method: req.method, path: req.url, headers, agent: false }, response => {
          if (finished || failing) { response.destroy(); return; }
          upstreamResponse = response;
          response.on('error', () => fail(failure('UPSTREAM_UNAVAILABLE')));
          response.on('aborted', () => fail(failure('UPSTREAM_UNAVAILABLE')));
          res.writeHead(response.statusCode, response.statusMessage,
            filteredHeaders(response.rawHeaders, hopHeaders(response.rawHeaders)));
          res.flushHeaders(); // SSE/large downloads must become visible immediately.
          response.pipe(res);
        });
        upstream.on('error', () => fail(failure('UPSTREAM_UNAVAILABLE')));
        if (isVerify) upstream.end(buffered);
        else {
          let size = 0;
          meter = new Transform({ transform(chunk, encoding, callback) {
            size += chunk.length;
            callback(size > REQUEST_LIMIT ? failure('PAYLOAD_TOO_LARGE') : null, size > REQUEST_LIMIT ? undefined : chunk);
          } });
          meter.on('error', fail);
          req.pipe(meter).pipe(upstream);
        }
      };
      run().catch(fail);
    });
  }
  return { handle, localSession };
}
