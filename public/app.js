// Standalone ES module. All server-provided text enters the DOM through textContent.
// CSRF and UI choices live only in this module; no browser storage is used.
const $ = (id) => document.getElementById(id);
const state = {
  csrf: '', snapshot: null, fetchedAt: null, refreshError: '', refreshPromise: null,
  catalog: { teams: [], memories: [] }, catalogLoaded: false, catalogBusy: false,
  catalogError: '', catalogPromise: null, configEpoch: 0, searchVersion: 0,
  selectedMemory: '', selections: new Map(), sessionBusy: new Set(),
  sessionMessages: new Map(), sessionCards: new Map(), settingsDirty: false,
  settingsBusy: false, createBusy: false, searchBusy: false, guideBusy: false,
  checkBusy: false, guide: null, guideStale: false, toastTimer: null,
};
const tabNames = ['library', 'connections', 'devices', 'settings'];
const initialTab = location.hash.slice(1);
const memoryKey = (memory) => JSON.stringify([String(memory.teamId || ''), String(memory.agentId || memory.id || '')]);
const text = (value, fallback = '') => ['string', 'number', 'boolean'].includes(typeof value) ? String(value) : fallback;
const array = (value) => Array.isArray(value) ? value : [];
const node = (tag, className = '', value) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = text(value);
  return element;
};
const put = (element, value) => {
  const next = text(value);
  if (element.textContent !== next) element.textContent = next;
};
const settings = () => state.snapshot?.settings || {};
const bindings = () => array(state.snapshot?.bindings);
const sessions = () => array(state.snapshot?.sessions);
const activeBinding = (id) => bindings().find((binding) => binding.enabled === true && binding.sessionId === id);
const memoryByKey = (key) => state.catalog.memories.find((memory) => memoryKey(memory) === key);
const teamName = (id) => text(state.catalog.teams.find((team) => team.id === id)?.name, text(id, '团队未报告'));
const memoryName = (binding) => text(memoryByKey(memoryKey(binding))?.name, text(binding.agentId, '项目未报告'));
const hasPositiveCount = (value) => value === true || (typeof value === 'number' && value > 0);
const reportCount = (value) => value === true ? '是' : value === false ? '否' : text(value, '未报告');
const errorMessage = (error) => text(error?.message, text(error, '请求失败，请重试。')).slice(0, 800);
function dateValue(value) {
  if (!value) return null;
  const date = new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : value);
  return Number.isNaN(date.getTime()) ? null : date;
}
function dateText(value, timeOnly = false) {
  const date = dateValue(value);
  if (!date) return '未报告';
  return new Intl.DateTimeFormat('zh-CN', timeOnly
    ? { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }
    : { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(date);
}
function message(element, value, status = '') {
  put(element, value);
  element.dataset.state = status;
}
function toast(value, status = '') {
  clearTimeout(state.toastTimer);
  message($('toast'), value, status);
  $('toast').hidden = false;
  state.toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6500);
}
function setFormBusy(form, busy) {
  form.setAttribute('aria-busy', String(busy));
  for (const control of form.querySelectorAll('input, select, textarea, button')) control.disabled = busy;
}
function setTab(name, focus = false) {
  const target = tabNames.includes(name) ? name : 'library';
  for (const tab of document.querySelectorAll('[data-tab]')) {
    const selected = tab.dataset.tab === target;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    $(`panel-${tab.dataset.tab}`).hidden = !selected;
    if (selected && focus) tab.focus();
  }
  if (location.hash !== `#${target}`) history.replaceState(null, '', `#${target}`);
}

async function api(path, input) {
  const isPost = input !== undefined;
  if (isPost && !state.csrf) throw new Error('安全会话尚未建立，请先刷新页面状态。');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const headers = { accept: 'application/json' };
    if (isPost) {
      headers['content-type'] = 'application/json';
      headers['x-memory-csrf'] = state.csrf;
    }
    const response = await fetch(path, {
      method: isPost ? 'POST' : 'GET', headers, credentials: 'same-origin',
      cache: 'no-store', signal: controller.signal,
      ...(isPost ? { body: JSON.stringify(input) } : {}),
    });
    let result;
    try { result = await response.json(); }
    catch { throw new Error(`服务返回了无法读取的响应（HTTP ${response.status}）。`); }
    if (!response.ok || result?.ok !== true) {
      const detail = text(result?.error?.message, `请求失败（HTTP ${response.status}）。`);
      const code = text(result?.error?.code);
      throw new Error(`${detail}${code ? ` [${code}]` : ''}`);
    }
    return result;
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('请求超时，请检查本机服务是否正在运行。');
    if (error instanceof TypeError) throw new Error('无法访问本机服务，请检查服务进程和网络连接。');
    throw error;
  } finally { clearTimeout(timeout); }
}

function renderHeader() {
  const snapshot = state.snapshot;
  const connector = snapshot?.connector || {};
  const indicator = $('connector-indicator');
  const stale = Boolean(state.refreshError);
  indicator.dataset.state = !snapshot || stale ? 'unknown' : connector.online === true ? 'online' : 'offline';
  put($('connector-label'), stale ? '状态待刷新' : !snapshot ? '正在读取状态' : connector.online === true ? '本机连接器在线' : '本机连接器离线');
  indicator.title = `最近心跳：${dateText(connector.lastSeen)}。连接器在线仅表示收到心跳。`;
  const visible = visibleSessions();
  put($('summary-sessions'), snapshot ? visible.filter((session) => session.eligible === true && session.live !== false).length : '—');
  put($('summary-bindings'), snapshot ? bindings().filter((binding) => binding.enabled === true).length : '—');
  put($('summary-heartbeat'), connector.lastSeen ? dateText(connector.lastSeen, true) : '未报告');
  $('summary-heartbeat').title = dateText(connector.lastSeen);
  put($('connector-detail'), stale ? '状态已过期，请刷新确认' : connector.online === true ? '已收到心跳 · 不代表已同步' : '尚未收到有效的近期心跳');
  put($('sessions-updated'), state.fetchedAt ? `更新于 ${dateText(state.fetchedAt, true)}` : '尚未读取状态');
  $('sessions-stale').hidden = !stale || !snapshot;
  $('app-error').hidden = !stale;
  put($('app-error'), stale ? `状态读取失败：${state.refreshError}${state.fetchedAt ? ` 上次成功读取：${dateText(state.fetchedAt)}。` : ''} 请使用顶部刷新按钮重试。` : '');
  $('onboarding').hidden = !snapshot || settings().credentialConfigured === true;
  put($('app-version'), text(snapshot?.version));
  $('refresh-button').disabled = Boolean(state.refreshPromise);
  $('refresh-button').setAttribute('aria-busy', String(Boolean(state.refreshPromise)));
  for (const button of document.querySelectorAll('[data-check]')) {
    button.disabled = state.checkBusy || !state.csrf;
    put(button, state.checkBusy ? '正在检查…' : '检查服务');
  }
}

function visibleSessions() {
  const active = bindings().filter((binding) => binding.enabled === true);
  const result = sessions().filter((session) => session.eligible === true || active.some((binding) => binding.sessionId === session.id));
  const seen = new Set(result.map((session) => session.id));
  for (const binding of active) {
    if (seen.has(binding.sessionId)) continue;
    seen.add(binding.sessionId);
    result.push({ id: binding.sessionId, title: binding.title || binding.memberName || '对话暂未上报', parentSessionId:binding.parentSessionId,memberName:binding.memberName,cwd: '', provider: binding.status?.provider,
      model: binding.status?.model, eligible: false, live: false, unreported: true });
  }
  return result;
}
function fillMemorySelect(select, value, placeholder, extraBinding = null) {
  const options = state.catalog.memories.map((memory) => ({
    value: memoryKey(memory), label: text(memory.name, text(memory.id)),
  }));
  if (extraBinding && !options.some((option) => option.value === memoryKey(extraBinding))) {
    options.unshift({ value: memoryKey(extraBinding), label: `${memoryName(extraBinding)} · 当前映射（目录未返回）` });
  }
  if (value && !options.some((option) => option.value === value)) options.push({ value, label: '原选择暂不可用，请重新选择', disabled: true });
  const signature = JSON.stringify([placeholder, options]);
  if (select.dataset.options !== signature) {
    const fragment = document.createDocumentFragment();
    const first = node('option', '', placeholder);
    first.value = '';
    fragment.append(first);
    for (const item of options) {
      const option = node('option', '', item.label);
      option.value = item.value;
      option.disabled = Boolean(item.disabled);
      fragment.append(option);
    }
    select.replaceChildren(fragment);
    select.dataset.options = signature;
  }
  if (select.value !== value) select.value = value || '';
}
function createSessionCard(id) {
  const card = node('article', 'session-card');
  const heading = node('div', 'session-heading');
  const titleBlock = node('div', 'session-title');
  const title = node('h3');
  const root = node('p', 'session-root');
  const badge = node('span', 'badge badge-neutral');
  titleBlock.append(title, root);
  heading.append(titleBlock, badge);
  const meta = node('div', 'session-meta');
  const provider = node('span');
  const model = node('span');
  const live = node('span');
  meta.append(provider, model, live);
  const actions = node('div', 'session-actions');
  const label = node('label', 'field');
  const labelText = node('span', '', '目标项目');
  const select = node('select');
  label.append(labelText, select);
  const connect = node('button', 'button button-primary', '连接');
  connect.type = 'button';
  const disconnect = node('button', 'button button-danger', '断开');
  disconnect.type = 'button';
  const search = node('button', 'button button-secondary', '搜索记忆');
  search.type = 'button';
  actions.append(label, connect, disconnect, search);
  const mapping = node('p', 'session-hint');
  const report = node('div', 'session-report');
  const phase = node('span');
  const confirmedWrap = node('span', '', '已确认');
  const confirmed = node('strong');
  confirmedWrap.append(confirmed);
  const pendingWrap = node('span', '', '待处理');
  const pending = node('strong');
  pendingWrap.append(pending);
  const syncWrap = node('span', '', '最近同步');
  const sync = node('strong');
  syncWrap.append(sync);
  report.append(phase, confirmedWrap, pendingWrap, syncWrap);
  const statusError = node('p', 'session-error');
  const hint = node('p', 'session-hint');
  const actionMessage = node('p', 'form-message');
  actionMessage.setAttribute('role', 'status');
  card.append(heading, meta, actions, mapping, report, statusError, hint, actionMessage);
  select.addEventListener('change', () => {
    state.selections.set(id, select.value);
    state.sessionMessages.delete(id);
    updateSessionCard(id);
  });
  connect.addEventListener('click', () => connectSession(id));
  disconnect.addEventListener('click', () => disconnectSession(id));
  search.addEventListener('click', () => {
    const binding = activeBinding(id);
    if (!binding) return;
    selectMemory(memoryKey(binding));
    setTab('library');
    $('search-query').focus();
    $('search-form').scrollIntoView({ block: 'center' });
  });
  const refs = { card, title, root, badge, provider, model, live, select, connect, disconnect, search,
    mapping, report, phase, confirmed, pending, sync, statusError, hint, actionMessage };
  state.sessionCards.set(id, refs);
  return refs;
}
function updateSessionCard(id) {
  const session = visibleSessions().find((item) => item.id === id);
  const refs = state.sessionCards.get(id);
  if (!session || !refs) return;
  const binding = activeBinding(id);
  const status = binding?.status || {};
  const busy = state.sessionBusy.has(id);
  const chosen = state.selections.has(id) ? state.selections.get(id) : binding ? memoryKey(binding) : state.selectedMemory || (state.catalog.memories.length===1?memoryKey(state.catalog.memories[0]):'');
  const identical = Boolean(binding && chosen === memoryKey(binding));
  const canConnect = session.eligible === true && session.live !== false && state.snapshot?.connector?.online === true
    && settings().credentialConfigured === true && !state.refreshError && !state.catalogError;
  put(refs.title, text(session.title, '未命名会话'));
  const cwd = text(session.cwd);
  const folder = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  put(refs.root, cwd ? `工作目录 · ${folder || cwd}` : `会话 ID · ${text(session.id)}`);
  refs.root.title = cwd || text(session.id);
  put(refs.provider, `提供商 · ${text(session.provider, text(status.provider, '未报告'))}`);
  put(refs.model, `模型 · ${text(session.model, text(status.model, '未报告'))}`);
  put(refs.live, session.unreported ? '连接器尚未报告此会话' : session.live === false ? '会话当前未活动' : session.eligible === true ? session.parentSessionId ? `团队成员 · ${text(session.memberName,session.title)}` : '主对话' : '当前不具备连接资格');
  let badgeLabel = binding ? '连接已启用' : '尚未连接';
  let badgeClass = 'badge badge-neutral';
  if (state.refreshError) badgeLabel = '状态待刷新';
  else if (binding && status.error) { badgeLabel = '同步有错误'; badgeClass = 'badge badge-error'; }
  else if (binding && hasPositiveCount(status.pending)) { badgeLabel = '有待处理记录'; badgeClass = 'badge badge-warning'; }
  else if (binding && hasPositiveCount(status.confirmed)) { badgeLabel = '有已确认记录'; badgeClass = 'badge badge-success'; }
  refs.badge.className = badgeClass;
  put(refs.badge, badgeLabel);
  fillMemorySelect(refs.select, chosen, state.catalogBusy ? '正在读取项目…' : '请选择项目', binding);
  refs.select.disabled = busy || !state.catalogLoaded || state.catalogBusy;
  refs.select.setAttribute('aria-label', `为 ${text(session.title, '此会话')} 选择目标项目`);
  refs.connect.disabled = busy || !canConnect || !chosen || identical || !memoryByKey(chosen);
  put(refs.connect, busy ? '处理中…' : identical ? '当前连接' : binding ? '切换连接' : '连接');
  refs.disconnect.hidden = !binding;
  refs.disconnect.disabled = busy || !state.csrf || Boolean(state.refreshError);
  refs.disconnect.setAttribute('aria-label', `断开 ${text(session.title, '此会话')} 的记忆连接`);
  refs.search.hidden = !binding;
  refs.search.disabled = busy || !settings().credentialConfigured;
  put(refs.mapping, binding ? `当前映射：${memoryName(binding)} · 启用于 ${dateText(binding.createdAt)}` : '选定项目并点击“连接”后，才会建立映射。');
  refs.report.hidden = !binding;
  put(refs.phase, `报告阶段：${text(status.phase, '尚未上报')}`);
  put(refs.confirmed, reportCount(status.confirmed));
  put(refs.pending, reportCount(status.pending));
  put(refs.sync, dateText(status.lastSync));
  refs.sync.title = dateValue(status.lastSync)?.toISOString() || '尚无同步时间报告';
  refs.statusError.hidden = !binding || !status.error;
  put(refs.statusError, status.error ? `最近错误：${errorMessage(status.error)}` : '');
  let hint = '';
  if (state.refreshError) hint = '等待成功刷新后再操作连接。';
  else if (session.eligible !== true || session.live === false) hint = '此会话目前无法新建连接。已有映射会保留，也可主动断开。';
  else if (state.snapshot?.connector?.online !== true) hint = '本机连接器离线。请先启动连接器，已有映射会保留。';
  else if (!settings().credentialConfigured) hint = '请先在设置中配置用户密钥。';
  else if (state.catalogError) hint = '项目目录暂不可用，请刷新列表后连接。';
  else if (binding && !identical && chosen) hint = '切换只影响之后的新消息；旧记忆和历史记录会保留。';
  else if (binding && !hasPositiveCount(status.confirmed)) hint = '映射已启用；尚无已确认记录报告。连接器在线不代表同步完成。';
  put(refs.hint, hint);
  refs.hint.hidden = !hint;
  const result = state.sessionMessages.get(id);
  message(refs.actionMessage, result?.text || '', result?.status || '');
  refs.actionMessage.hidden = !result?.text;
  refs.card.setAttribute('aria-busy', String(busy));
}
function renderSessions() {
  const list = $('sessions-list');
  const visible = visibleSessions();
  const ids = new Set(visible.map((session) => session.id));
  for (const [id, refs] of state.sessionCards) {
    if (!ids.has(id)) { refs.card.remove(); state.sessionCards.delete(id); }
  }
  if (!visible.length) {
    state.sessionCards.clear();
    const empty = node('div', 'empty-state');
    empty.append(node('h3', '', state.refreshError && !state.snapshot ? '暂时无法读取会话' : '还没有可连接的对话或成员'));
    empty.append(node('p', '', state.snapshot?.connector?.online === true
      ? '打开对话后即可选择项目。团队成员会自动跟随主对话所属项目。'
      : '启动本机 DSH 连接器后，在客户端打开对话或成员。你也可以先去“接入设备”查看配置步骤。'));
    const button = node('button', 'button button-secondary', '查看接入指南');
    button.type = 'button';
    button.addEventListener('click', () => setTab('devices'));
    empty.append(button);
    list.replaceChildren(empty);
    return;
  }
  for (const child of [...list.children]) if (!child.classList.contains('session-card')) child.remove();
  for (const session of visible) {
    const refs = state.sessionCards.get(session.id) || createSessionCard(session.id);
    if (refs.card.parentNode !== list) list.append(refs.card);
    updateSessionCard(session.id);
  }
}

function renderSettings(force = false) {
  const current = settings();
  const configured = current.credentialConfigured === true;
  put($('credential-status'), state.snapshot ? configured ? '已配置密钥' : '尚未配置密钥' : '尚未读取');
  $('credential-status').className = configured ? 'badge badge-success' : 'badge badge-warning';
  if (state.snapshot && (force || !state.settingsDirty) && !state.settingsBusy) {
    $('settings-core').value = text(current.coreURL);
    $('settings-proxy').value = text(current.proxyURL);
    $('settings-panel').value = text(current.panelURL);
    $('official-panel').href=text(current.panelURL,'http://127.0.0.1:8125/');
    $('settings-team').value = text(current.defaultTeamId);
    $('settings-agent-selection').checked=current.agentSelection!==false;
    $('settings-auto-members').checked=current.autoJoinMembers!==false;
  }
  $('settings-save').disabled = state.settingsBusy || !state.csrf;
  put($('settings-save'), state.settingsBusy ? '正在保存…' : '保存设置');
}
function renderCatalog() {
  const memories = state.catalog.memories;
  const teams = state.catalog.teams;
  put($('memory-count'), state.catalogLoaded ? memories.length : '—');
  $('catalog-error').hidden = !state.catalogError;
  put($('catalog-error'), state.catalogError ? `目录读取失败：${state.catalogError}${state.catalogLoaded ? ' 当前保留上次成功读取的列表。' : ''}` : '');
  const list = $('memory-list');
  const fragment = document.createDocumentFragment();
  for (const memory of memories) {
    const key = memoryKey(memory);
    const card = node('article', `card memory-card${state.selectedMemory === key ? ' is-selected' : ''}`);
    const members=bindings().filter(b=>b.enabled&&b.agentId===memory.id&&b.teamId===memory.teamId);
    card.append(node('h3', '', text(memory.name, text(memory.id))), node('p', 'memory-team', `${members.length} 个对话与成员 · ${members.reduce((n,b)=>n+(b.status?.confirmed??0),0)} 条已确认记忆片段`));
    const visibility = memory.visibility === 'private' ? '私有' : text(memory.visibility, '可见性未报告');
    card.append(node('span', 'badge badge-neutral', visibility+' · 项目内共享'));
    const advanced=node('details');advanced.append(node('summary','','存储信息'));advanced.append(node('p','memory-id',`分组：${teamName(memory.teamId)} · 存储 ID：${text(memory.id)}`));card.append(advanced);
    const select = node('button', 'button button-secondary', state.selectedMemory === key ? '已选中 · 搜索记忆' : '搜索此记忆');
    select.type = 'button';
    select.setAttribute('aria-pressed', String(state.selectedMemory === key));
    select.addEventListener('click', () => {
      selectMemory(key);
      $('search-query').focus();
      $('search-form').scrollIntoView({ block: 'center' });
    });
    const connect=node('button','button button-primary','接入对话');connect.type='button';connect.addEventListener('click',()=>{state.selectedMemory=key;for(const s of visibleSessions())if(!activeBinding(s.id))state.selections.set(s.id,key);renderSessions();setTab('connections');});
    card.append(connect,select);
    fragment.append(card);
  }
  if (!memories.length) {
    const empty = node('div', 'empty-state');
    empty.append(node('h3', '', state.catalogBusy ? '正在读取项目' : settings().credentialConfigured ? '还没有项目' : '先配置你的记忆服务'));
    empty.append(node('p', '', state.catalogError ? '请检查服务配置，或刷新列表重试。' : settings().credentialConfigured ? '选择所属团队，创建第一份私有项目。' : '前往设置填写服务地址和用户密钥，再读取团队与项目。'));
    fragment.append(empty);
  }
  list.replaceChildren(fragment);
  const selectedTeam = $('create-team').value || text(settings().defaultTeamId);
  const teamOptions = document.createDocumentFragment();
  const placeholder = node('option', '', teams.length ? '请选择团队' : '暂无可用团队');
  placeholder.value = '';
  teamOptions.append(placeholder);
  const datalist = document.createDocumentFragment();
  for (const team of teams) {
    const option = node('option', '', text(team.name, text(team.id)));
    option.value = text(team.id);
    teamOptions.append(option);
    const hint = node('option', '', text(team.name));
    hint.value = text(team.id);
    datalist.append(hint);
  }
  $('create-team').replaceChildren(teamOptions);
  $('create-team').value = teams.some((team) => team.id === selectedTeam) ? selectedTeam : teams[0]?.id || '';
   $('create-team').closest('label').hidden=teams.length<=1;
  $('settings-teams').replaceChildren(datalist);
  const existingTarget = bindings().find((binding) => memoryKey(binding) === state.selectedMemory);
  fillMemorySelect($('search-memory'), state.selectedMemory, '请选择项目', existingTarget);
  const guideValue = $('guide-memory').value;
  fillMemorySelect($('guide-memory'), guideValue, '暂不指定项目');
  $('create-button').disabled = state.createBusy || !state.csrf || !teams.length || !settings().credentialConfigured;
  $('toggle-create').disabled = !state.csrf || !settings().credentialConfigured;
  $('catalog-refresh').disabled = state.catalogBusy || !state.csrf || !settings().credentialConfigured;
  put($('catalog-refresh'), state.catalogBusy ? '正在读取…' : '刷新列表');
  $('search-button').disabled = state.searchBusy || !state.csrf || !state.selectedMemory || !settings().credentialConfigured;
  $('guide-button').disabled = state.guideBusy || !state.csrf;
  renderSessions();
}
function selectMemory(key) {
  if (state.selectedMemory !== key) {
    state.searchVersion += 1;
    state.selectedMemory = key;
    $('search-results').replaceChildren();
    message($('search-message'), '已切换目标项目，输入关键词开始搜索。');
  }
  renderCatalog();
}
async function refreshState({ bootstrap = false, force = false } = {}) {
  if (state.refreshPromise) {
    try { await state.refreshPromise; }
    catch (error) { if (!force) throw error; }
    if (!force) return state.snapshot;
  }
  const operation = (async () => {
    try {
      const next = await api(bootstrap || !state.csrf ? '/api/bootstrap' : '/api/state');
      if (bootstrap || !state.csrf) {
        if (typeof next.csrf !== 'string' || !next.csrf) throw new Error('服务未返回安全会话令牌，暂时无法执行操作。');
        state.csrf = next.csrf;
      }
      state.snapshot = next;
      state.fetchedAt = new Date();
      state.refreshError = '';
      renderSettings();
      renderHeader();
      renderSessions();
      return next;
    } catch (error) {
      state.refreshError = errorMessage(error);
      renderHeader();
      renderSessions();
      throw error;
    }
  })();
  state.refreshPromise = operation;
  renderHeader();
  try { return await operation; }
  finally { state.refreshPromise = null; renderHeader(); }
}
async function loadCatalog(options = {}) {
  if (state.catalogPromise) {
    if (options.force !== true) return state.catalogPromise;
    await state.catalogPromise;
  }
  if (!state.csrf || !settings().credentialConfigured) return false;
  const epoch = state.configEpoch;
  state.catalogBusy = true;
  state.catalogError = '';
  renderCatalog();
  const operation = (async () => {
    try {
      const result = await api('/api/catalog', {});
      if (epoch !== state.configEpoch) return false;
      state.catalog = { teams: array(result.teams), memories: array(result.memories) };
      state.catalogLoaded = true;
      return true;
    } catch (error) {
      if (epoch === state.configEpoch) state.catalogError = errorMessage(error);
      return false;
    } finally { state.catalogBusy = false; renderCatalog(); }
  })();
  state.catalogPromise = operation;
  try { return await operation; }
  finally { if (state.catalogPromise === operation) state.catalogPromise = null; }
}
async function connectSession(id) {
  const session = visibleSessions().find((item) => item.id === id);
  const refs = state.sessionCards.get(id);
  const selected = memoryByKey(refs?.select.value);
  if (!session || !selected || state.sessionBusy.has(id) || refs.connect.disabled) return;
  state.sessionBusy.add(id);
  state.sessionMessages.set(id, { text: '正在提交连接，等待服务端确认…', status: '' });
  updateSessionCard(id);
  let accepted = false;
  try {
    await api('/api/bindings', { sessionId: id, agentId: selected.id, teamId: selected.teamId });
    accepted = true;
    await refreshState({ force: true });
    const confirmed = activeBinding(id);
    const matches = confirmed && confirmed.agentId === selected.id && confirmed.teamId === selected.teamId;
    state.sessionMessages.set(id, { text: matches ? '服务端已确认此映射；同步进度以实际报告为准。' : '请求已接收，尚未从状态接口确认目标映射。请刷新检查。', status: matches ? 'success' : '' });
  } catch (error) {
    state.sessionMessages.set(id, { text: `${accepted ? '连接请求已接收，但状态刷新失败：' : '连接失败：'}${errorMessage(error)}`, status: 'error' });
  } finally { state.sessionBusy.delete(id); renderSessions(); }
}
async function disconnectSession(id) {
  const binding = activeBinding(id);
  if (!binding || state.sessionBusy.has(id)) return;
  state.sessionBusy.add(id);
  state.sessionMessages.set(id, { text: '正在撤销连接，远程记忆会保留…', status: '' });
  updateSessionCard(id);
  let accepted = false;
  try {
    await api('/api/bindings/disconnect', { id: binding.id });
    accepted = true;
    await refreshState({ force: true });
    const stillActive = activeBinding(id);
    const confirmed = !stillActive;
    const result = confirmed ? '服务端已确认连接断开。远程记忆和旧历史记录已保留。' : '断开请求已接收，当前状态仍有启用的连接，请刷新确认。';
    state.sessionMessages.set(id, { text: result, status: confirmed ? 'success' : '' });
    toast(result);
  } catch (error) {
    state.sessionMessages.set(id, { text: `${accepted ? '断开请求已接收，但状态刷新失败：' : '断开失败：'}${errorMessage(error)}`, status: 'error' });
    toast(state.sessionMessages.get(id).text, 'error');
  } finally { state.sessionBusy.delete(id); renderSessions(); }
}

async function createMemory(event) {
  event.preventDefault();
  if (state.createBusy || !$('create-memory-card').reportValidity()) return;
  const name = $('create-name').value.trim();
  const teamId = $('create-team').value;
  if (!name || !teamId) { message($('create-message'), '请选择团队并填写项目名称。', 'error'); return; }
  const epoch = state.configEpoch;
  state.createBusy = true;
  setFormBusy($('create-memory-card'), true);
  message($('create-message'), '正在创建私有项目…');
  try {
    const description = $('create-description').value.trim();
    const result = await api('/api/memories', { teamId, name, ...(description ? { description } : {}) });
    if (epoch !== state.configEpoch) {
      message($('create-message'), '服务配置已更改；创建请求已完成，请在原服务中确认结果。');
      return;
    }
    if (!result.memory?.id) throw new Error('服务未返回新项目标识，请刷新列表确认创建结果。');
    const memory = result.memory;
    if (!state.catalog.memories.some((item) => memoryKey(item) === memoryKey(memory))) state.catalog.memories.push(memory);
    state.searchVersion += 1;
    state.selectedMemory = memoryKey(memory);
    $('create-name').value = '';
    $('create-description').value = '';
    $('search-results').replaceChildren();
    message($('search-message'), '新项目已选中，可以连接会话或搜索记忆。');
    const updated = await loadCatalog();
    message($('create-message'), updated ? '项目已创建。连接会话后，新消息将开始积累记忆。' : '项目已创建；列表暂未刷新，请稍后刷新确认。', updated ? 'success' : '');
  } catch (error) { message($('create-message'), errorMessage(error), 'error'); }
  finally {
    state.createBusy = false;
    setFormBusy($('create-memory-card'), false);
    renderCatalog();
  }
}
async function searchMemory(event) {
  event.preventDefault();
  const memory = memoryByKey($('search-memory').value) || bindings().find((item) => memoryKey(item) === state.selectedMemory);
  const query = $('search-query').value.trim();
  if (state.searchBusy || !memory || !query) { if (!query) $('search-query').focus(); return; }
  const epoch = state.configEpoch;
  const version = state.searchVersion;
  state.searchBusy = true;
  setFormBusy($('search-form'), true);
  put($('search-button'), '搜索中…');
  $('search-results').replaceChildren();
  message($('search-message'), `正在搜索 ${text(memory.name, text(memory.agentId, text(memory.id)))}…`);
  try {
    const result = await api('/api/search', { agentId: memory.agentId || memory.id, teamId: memory.teamId, query, limit: 10 });
    if (epoch !== state.configEpoch || version !== state.searchVersion) return;
    const items = array(result.items);
    const fragment = document.createDocumentFragment();
    for (const item of items) {
      const article = node('article', 'search-result');
      article.append(node('p', '', text(item.text)));
      const source = node('div', 'result-source');
      source.append(node('span', '', `来源会话 · ${text(item.sourceSession, '未报告')}`), node('span', '', `记录 · ${text(item.id, '未报告')}`));
      if (typeof item.score === 'number' && Number.isFinite(item.score)) source.append(node('span', '', `相关度 · ${item.score.toFixed(3)}`));
      article.append(source);
      fragment.append(article);
    }
    if (!items.length) {
      const empty = node('div', 'empty-state');
      empty.append(node('h3', '', result.partial ? '暂未返回匹配结果' : '没有找到匹配的记忆'), node('p', '', result.partial ? '部分搜索未完成，请参考下方说明并稍后重试。' : '试试其他关键词；新连接的会话需要先有已确认的记忆记录。'));
      fragment.append(empty);
    }
    $('search-results').replaceChildren(fragment);
    const detail = `${items.length} 条结果 · ${text(memory.name, text(memory.agentId, text(memory.id)))}${result.partial ? ' · 部分搜索未完成' : ''}`;
    message($('search-message'), `${detail}${result.warning ? `。${text(result.warning)}` : ''}`, result.partial || result.warning ? '' : 'success');
  } catch (error) {
    if (epoch === state.configEpoch && version === state.searchVersion) message($('search-message'), `搜索失败：${errorMessage(error)}`, 'error');
  }
  finally {
    state.searchBusy = false;
    setFormBusy($('search-form'), false);
    put($('search-button'), '搜索');
    renderCatalog();
  }
}
function invalidateGuide() {
  if (!state.guide) return;
  state.guideStale = true;
  for (const button of $('guide-output').querySelectorAll('[data-export]')) button.disabled = true;
  const warning = $('guide-stale');
  if (warning) warning.hidden = false;
  message($('guide-message'), '配置选项已更改，请重新生成指南。');
}
function renderGuide() {
  const guide = state.guide;
  if (!guide) return;
  const output = $('guide-output');
  const heading = node('div', 'guide-heading');
  heading.append(node('h2', '', text(guide.title, '客户端接入指南')), node('span', 'badge badge-neutral', '指南已生成 · 客户端接入尚未验证'));
  const fragment = document.createDocumentFragment();
  fragment.append(heading);
  const steps = node('ol', 'guide-steps');
  for (const step of array(guide.steps)) steps.append(node('li', '', text(step)));
  fragment.append(steps);
  const configHeading = node('div', 'config-heading');
  configHeading.append(node('h3', '', '配置与命令'));
  const actions = node('div', 'config-actions');
  const copy = node('button', 'button button-secondary', '复制配置');
  copy.type = 'button';
  copy.dataset.export = 'copy';
  copy.disabled = !guide.config || state.guideStale;
  copy.addEventListener('click', async () => {
    if (!state.guide || state.guideStale) return;
    try {
      await navigator.clipboard.writeText(text(state.guide.config));
      toast('配置已复制。请在目标设备安全替换密钥占位符。');
    } catch { toast('浏览器未允许自动复制。请选中配置文本，使用系统复制快捷键。', 'error'); }
  });
  const download = node('button', 'button button-secondary', '下载');
  download.type = 'button';
  download.dataset.export = 'download';
  download.disabled = !guide.config || state.guideStale;
  download.addEventListener('click', downloadGuide);
  actions.append(copy, download);
  configHeading.append(actions);
  const config = node('pre', 'config-content', text(guide.config, '此指南没有独立配置片段，请按上述步骤操作。'));
  config.tabIndex = 0;
  config.setAttribute('aria-label', '接入配置，密钥使用占位符');
  fragment.append(configHeading, config);
  const notes = node('ul', 'guide-notes');
  notes.append(node('li', '', '配置中使用密钥占位符，需在目标设备自行安全填写。生成、复制或下载指南不会自动完成设备接入。'));
  for (const note of array(guide.notes)) notes.append(node('li', '', text(note)));
  fragment.append(notes, node('p', 'guide-generated', `生成于 ${dateText(guide.generatedAt)} · 根据当时选项生成`));
  const stale = node('p', 'notice notice-subtle guide-stale', '当前表单选项已更改。请重新生成指南后再复制或下载。');
  stale.id = 'guide-stale';
  stale.hidden = !state.guideStale;
  fragment.append(stale);
  output.replaceChildren(fragment);
}
function downloadGuide() {
  if (!state.guide || state.guideStale || !state.guide.config) return;
  const blob = new Blob([text(state.guide.config)], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = node('a');
  anchor.href = url;
  anchor.download = `memory-desk-${state.guide.client}-config.txt`;
  anchor.hidden = true;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  toast('配置下载已发起。指南中的密钥仍为占位符。');
}
async function generateGuide(event) {
  event.preventDefault();
  if (state.guideBusy || !$('guide-form').reportValidity()) return;
  const client = $('guide-client').value;
  const selected = memoryByKey($('guide-memory').value);
  const host = $('guide-host').value.trim();
  const sshUser = $('guide-user').value.trim();
  const epoch = state.configEpoch;
  state.guideBusy = true;
  setFormBusy($('guide-form'), true);
  put($('guide-button'), '正在生成…');
  message($('guide-message'), '正在读取服务端接入指南…');
  state.guide = null;
  state.guideStale = false;
  const waiting = node('div', 'empty-state');
  waiting.append(node('h3', '', '正在生成接入指南'), node('p', '', '配置会由本机 API 生成，使用密钥占位符。'));
  $('guide-output').replaceChildren(waiting);
  try {
    const result = await api('/api/guide', {
      client, ...(selected ? { agentId: selected.id, teamId: selected.teamId } : {}),
      ...(host ? { host } : {}), ...(sshUser ? { sshUser } : {}),
    });
    if (epoch !== state.configEpoch) {
      message($('guide-message'), '服务配置已更改，请重新生成指南。');
      const outdated = node('div', 'empty-state');
      outdated.append(node('h3', '', '请重新生成指南'), node('p', '', '服务配置已更新，先前请求的结果已忽略。'));
      $('guide-output').replaceChildren(outdated);
      return;
    }
    state.guide = { title: result.title, steps: result.steps, config: text(result.config), notes: result.notes, client, generatedAt: new Date() };
    renderGuide();
    message($('guide-message'), '指南已生成。请在目标客户端完成配置并验证接入。', 'success');
  } catch (error) {
    message($('guide-message'), errorMessage(error), 'error');
    const failed = node('div', 'empty-state');
    failed.append(node('h3', '', '指南生成失败'), node('p', '', '请检查服务配置和主机信息后重试。'));
    $('guide-output').replaceChildren(failed);
  } finally {
    state.guideBusy = false;
    setFormBusy($('guide-form'), false);
    put($('guide-button'), '生成指南');
    renderCatalog();
  }
}
async function saveSettings(event) {
  event.preventDefault();
  if (state.settingsBusy || !$('settings-form').reportValidity()) return;
  const payload = {
    coreURL: $('settings-core').value.trim(), proxyURL: $('settings-proxy').value.trim(),
    panelURL: $('settings-panel').value.trim(), defaultTeamId: $('settings-team').value.trim(),agentSelection:$('settings-agent-selection').checked,autoJoinMembers:$('settings-auto-members').checked,
  };
  const key = $('settings-key').value.trim();
  if (key) payload.userKey = key;
  state.settingsBusy = true;
  setFormBusy($('settings-form'), true);
  renderSettings();
  message($('settings-message'), '正在保存配置…');
  let accepted = false;
  try {
    await api('/api/settings', payload);
    accepted = true;
    state.configEpoch += 1;
    state.searchVersion += 1;
    $('settings-key').value = '';
    state.settingsDirty = false;
    // Clear the previous service's catalog as soon as the save is accepted.
    state.catalog = { teams: [], memories: [] };
    state.catalogLoaded = false;
    state.catalogError = '';
    state.selectedMemory = '';
    $('search-results').replaceChildren();
    message($('search-message'), '服务配置已更新，请重新选择项目。');
    invalidateGuide();
    $('check-results').replaceChildren();
    put($('check-time'), '服务配置已更改，请重新检查。');
    renderCatalog();
    await refreshState({ force: true });
    const catalogOK = await loadCatalog({ force: true });
    message($('settings-message'), catalogOK ? '设置已保存，团队与项目已重新读取。' : '设置已保存；目录尚未读取成功，请检查服务配置。', catalogOK ? 'success' : '');
  } catch (error) {
    message($('settings-message'), `${accepted ? '设置已保存，但状态刷新失败：' : '保存失败：'}${errorMessage(error)}`, 'error');
  } finally {
    $('settings-key').value = '';
    state.settingsBusy = false;
    setFormBusy($('settings-form'), false);
    renderSettings(accepted && !state.refreshError);
    renderCatalog();
  }
}
async function checkServices() {
  if (state.checkBusy || !state.csrf) return;
  state.checkBusy = true;
  setTab('settings');
  renderHeader();
  put($('check-time'), '正在检查服务；检查不会修改连接或写入记忆。');
  $('check-results').replaceChildren();
  const selected = memoryByKey(state.selectedMemory);
  const epoch = state.configEpoch;
  try {
    const result = await api('/api/check', selected ? { agentId: selected.id, teamId: selected.teamId } : {});
    if (epoch !== state.configEpoch) return;
    const fragment = document.createDocumentFragment();
    for (const check of array(result.checks)) {
      const row = node('div', 'check-item');
      const labels = { pass: ['通过', 'badge-success'], fail: ['失败', 'badge-error'], warn: ['提醒', 'badge-warning'] };
      const [label, className] = labels[check.state] || ['未报告', 'badge-neutral'];
      row.append(node('span', `badge ${className}`, label));
      const copy = node('div');
      copy.append(node('h3', '', text(check.name, '检查项')), node('p', '', text(check.detail)));
      row.append(copy);
      fragment.append(row);
    }
    if (!array(result.checks).length) fragment.append(node('p', 'helper', '服务未返回检查项，无法据此判断服务状态。'));
    $('check-results').replaceChildren(fragment);
    put($('check-time'), `检查时间：${dateText(result.checkedAt)}。检查结果不代表会话已同步或客户端已接入。`);
  } catch (error) { if (epoch === state.configEpoch) put($('check-time'), `检查失败：${errorMessage(error)}`); }
  finally { state.checkBusy = false; renderHeader(); }
}

for (const tab of document.querySelectorAll('[data-tab]')) {
  tab.addEventListener('click', () => setTab(tab.dataset.tab));
  tab.addEventListener('keydown', (event) => {
    const current = tabNames.indexOf(tab.dataset.tab);
    let next;
    if (event.key === 'ArrowRight') next = (current + 1) % tabNames.length;
    else if (event.key === 'ArrowLeft') next = (current + tabNames.length - 1) % tabNames.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabNames.length - 1;
    else return;
    event.preventDefault();
    setTab(tabNames[next], true);
  });
}
for (const button of document.querySelectorAll('[data-open-tab]')) button.addEventListener('click', () => setTab(button.dataset.openTab));
for (const button of document.querySelectorAll('[data-check]')) button.addEventListener('click', checkServices);
window.addEventListener('hashchange', () => setTab(location.hash.slice(1)));
$('theme-button').addEventListener('click', () => {
  const currentDark = document.documentElement.dataset.theme === 'dark' || (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = currentDark ? 'light' : 'dark';
  $('theme-button').setAttribute('aria-label', currentDark ? '切换到深色主题' : '切换到浅色主题');
  $('theme-button').title = currentDark ? '切换到深色主题' : '切换到浅色主题';
});
$('refresh-button').addEventListener('click', async () => {
  try { await refreshState({ bootstrap: true, force: true }); await loadCatalog(); }
  catch (error) { toast(errorMessage(error), 'error'); }
});
$('catalog-refresh').addEventListener('click', loadCatalog);
$('toggle-create').addEventListener('click', () => {
  const form = $('create-memory-card');
  form.hidden = !form.hidden;
  $('toggle-create').setAttribute('aria-expanded', String(!form.hidden));
  if (!form.hidden) ($('create-team').value ? $('create-name') : $('create-team')).focus();
});
$('cancel-create').addEventListener('click', () => {
  $('create-memory-card').hidden = true;
  $('toggle-create').setAttribute('aria-expanded', 'false');
  $('toggle-create').focus();
});
$('create-memory-card').addEventListener('submit', createMemory);
$('search-form').addEventListener('submit', searchMemory);
$('search-memory').addEventListener('change', () => selectMemory($('search-memory').value));
$('search-query').addEventListener('input', () => {
  state.searchVersion += 1;
  $('search-results').replaceChildren();
  message($('search-message'), '输入关键词后点击搜索。');
});
$('guide-form').addEventListener('submit', generateGuide);
$('guide-form').addEventListener('input', invalidateGuide);
$('guide-form').addEventListener('change', invalidateGuide);
$('settings-form').addEventListener('input', () => {
  state.settingsDirty = true;
  message($('settings-message'), '有未保存的设置。');
});
$('settings-form').addEventListener('submit', saveSettings);
window.addEventListener('pagehide', () => { $('settings-key').value = ''; });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshState().catch(() => {});
});
$('tab-library').parentNode.insertBefore($('tab-library'),$('tab-connections'));
setTab(initialTab);
renderHeader();
renderCatalog();
(async () => {
  try {
    await refreshState({ bootstrap: true });
    if (!settings().credentialConfigured && !tabNames.includes(initialTab)) setTab('settings');
    await loadCatalog();
  } catch { /* The persistent error banner contains the failure and recovery action. */ }
})();
setInterval(() => {
  if (!document.hidden && state.csrf && !state.refreshPromise) refreshState().catch(() => {});
}, 10000);
