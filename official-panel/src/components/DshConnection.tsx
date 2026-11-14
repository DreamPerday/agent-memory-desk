import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Button, Input, Modal, Select, Tag } from 'tea-component';
import { useTranslation } from 'react-i18next';
import { useTeams, invalidateBackendCache } from '@/services';
import { useAuthStore } from '@/stores/auth';
import { getPanelSession } from '@/lib/panelSession';
import { DshClient, autoWikiStatus, identityMatches, pipelineState, type DshBinding, type DshCatalog, type DshSession, type DshSnapshot } from '@/lib/dsh-api';
import './dsh-connection.css';

const DshConnectionContext = createContext<(() => void) | null>(null);

/** Mounted only by App's authenticated branch. The original router and guards remain intact. */
export function DshConnectionProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  function close() {
    setOpen(false);
    window.requestAnimationFrame(() => returnFocus.current?.focus());
  }
  return (
    <DshConnectionContext.Provider value={() => {
      returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setOpen(true);
    }}>
      {children}
      {open && <DshConnectionDialog onClose={close} />}
    </DshConnectionContext.Provider>
  );
}

export function DshConnectionButton() {
  const open = useContext(DshConnectionContext);
  const { t } = useTranslation();
  return <Button className="_dsh-header-button" onClick={() => open?.()} disabled={!open}>{t('dsh.open')}</Button>;
}

function DshConnectionDialog({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const auth = useAuthStore((s) => s.auth);
  const { teams, activeTeamId } = useTeams();
  const [client] = useState(() => new DshClient());
  const [snapshot, setSnapshot] = useState<DshSnapshot | null>(null);
  const [catalog, setCatalog] = useState<DshCatalog | null>(null);
  const [projectId, setProjectId] = useState('');
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [updatedAt, setUpdatedAt] = useState('');
  const mounted = useRef(true);
  const refreshPending = useRef<Promise<void> | null>(null);
  const bootstrapped = useRef(false);
  const mutating = useRef(false);
  const activeTeam = teams.find((team) => team.team_id === activeTeamId);
  const allowed = identityMatches(auth?.user_id ?? '', auth?.instance_id ?? '', catalog);
  const projects = (catalog?.memories ?? []).filter((project) => !activeTeamId || project.teamId === activeTeamId);
  const selected = projects.find((project) => project.id === projectId);
  const mutationAllowed = allowed && !error && !loading && !busy;

  const errorText = useCallback((cause: unknown) => {
    if (cause instanceof Error && cause.name === 'AbortError') return t('dsh.timeout');
    if (cause instanceof TypeError) return t('dsh.network');
    return cause instanceof Error ? cause.message : t('dsh.unknown');
  }, [t]);

  const refresh = useCallback((): Promise<void> => {
    if (refreshPending.current) return refreshPending.current;
    const work = (async () => {
      try {
        const state = bootstrapped.current ? await client.state() : await client.bootstrap();
        bootstrapped.current = true;
        const data = await client.catalog();
        if (!mounted.current) return;
        setSnapshot(state);
        setCatalog(data);
        setError('');
        setUpdatedAt(new Date().toISOString());
      } catch (cause) {
        if (mounted.current) setError(errorText(cause));
        throw cause;
      } finally {
        if (mounted.current) setLoading(false);
      }
    })();
    refreshPending.current = work;
    void work.finally(() => { refreshPending.current = null; }).catch(() => undefined);
    return work;
  }, [client, errorText]);

  useEffect(() => {
    mounted.current = true;
    void refresh().catch(() => undefined);
    const interval = window.setInterval(() => {
      if (!document.hidden && !mutating.current) void refresh().catch(() => undefined);
    }, 10000);
    return () => { mounted.current = false; window.clearInterval(interval); };
  }, [refresh]);

  // A Team switch immediately invalidates a selection outside its official scope.
  useEffect(() => { setProjectId(''); }, [activeTeamId]);

  async function verifiedContext() {
    // Refresh account identity before every write, including revocation and creation.
    const data = await client.catalog();
    if (mounted.current) setCatalog(data);
    const session = getPanelSession();
    const latestAuth = useAuthStore.getState().auth;
    if (!identityMatches(session?.user?.user_id ?? '', session?.instanceId ?? '', data)
      || latestAuth?.user_id !== session?.user?.user_id
      || latestAuth?.instance_id !== session?.instanceId) throw new Error(t('dsh.mismatch'));
    return data;
  }

  async function mutate(key: string, action: () => Promise<void>) {
    if (mutating.current) return;
    mutating.current = true;
    setBusy(key);
    setNotice('');
    try {
      if (refreshPending.current) await refreshPending.current;
      await verifiedContext();
      await action();
      await refresh();
      if (mounted.current) setNotice(t('dsh.saved'));
    } catch (cause) {
      if (mounted.current) setError(errorText(cause));
    } finally {
      mutating.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  function createProject() {
    const teamId = activeTeamId;
    const projectName = name.trim();
    if (!teamId || !projectName || projectName.length > 120) return;
    void mutate('create', async () => {
      const data = await verifiedContext();
      if (!data.teams.some((team) => team.id === teamId)) throw new Error(t('dsh.noTeam'));
      const result = await client.request<{ ok: true; memory: { id: string } }>('/api/memories', { teamId, name: projectName });
      invalidateBackendCache();
      if (mounted.current) { setName(''); setProjectId(result.memory.id); }
    });
  }

  function connect(session: DshSession) {
    const project = selected;
    if (!project) return;
    void mutate(session.id, async () => {
      const fresh = await client.state();
      const current = fresh.sessions.find((item) => item.id === session.id);
      if (!current?.eligible || current.live !== true || !fresh.connector.online) throw new Error(t('dsh.stale'));
      const data = await verifiedContext();
      if (!data.memories.some((item) => item.id === project.id && item.teamId === project.teamId)) throw new Error(t('dsh.pickProject'));
      const parent = fresh.bindings.find((binding) => binding.enabled && binding.sessionId === current.parentSessionId);
      if (parent && (parent.agentId !== project.id || parent.teamId !== project.teamId)) throw new Error(t('dsh.memberFollows'));
      await client.request('/api/bindings', { sessionId: session.id, agentId: project.id, teamId: project.teamId });
    });
  }

  function disconnect(binding: DshBinding) {
    void mutate(binding.sessionId, async () => {
      await client.request('/api/bindings/disconnect', { id: binding.id });
    });
  }

  function date(value?: string) {
    if (!value) return t('dsh.unknown');
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? t('dsh.unknown') : parsed.toLocaleString(i18n.language);
  }

  const sessions = (snapshot?.sessions ?? []).filter((session) => session.eligible || snapshot?.bindings.some((binding) => binding.enabled && binding.sessionId === session.id));
  // Retain bindings whose session is no longer reported so revocation remains possible.
  for (const binding of snapshot?.bindings ?? []) {
    if (binding.enabled && !sessions.some((session) => session.id === binding.sessionId)) {
      sessions.push({ id: binding.sessionId, title: binding.title ?? binding.sessionId, parentSessionId: binding.parentSessionId, memberName: binding.memberName, live: false });
    }
  }
  sessions.sort((a, b) => (a.parentSessionId ?? a.id).localeCompare(b.parentSessionId ?? b.id) || Number(!!a.parentSessionId) - Number(!!b.parentSessionId));

  return (
    <Modal visible size="l" caption={t('dsh.open')} onClose={() => { if (!mutating.current) onClose(); }} className="_dsh-dialog">
      <Modal.Body>
        <div className="_dsh-content" aria-busy={loading || !!busy}>
          <p>{t('dsh.intro')}</p>
          <div className="_dsh-toolbar">
            <Tag theme={snapshot?.connector.online ? 'success' : 'warning'}>{t(snapshot?.connector.online ? 'dsh.online' : 'dsh.offline')}</Tag>
            <span>{t('dsh.heartbeat', { time: date(snapshot?.connector.lastSeen) })}</span>
            <Button loading={loading} disabled={!!busy} onClick={() => { setLoading(true); void refresh().catch(() => undefined); }}>{t('dsh.refresh')}</Button>
          </div>
          {loading && <p role="status">{t('dsh.loading')}</p>}
          {error && <div role="alert"><Alert type="error">{t('dsh.error', { detail: error })} {snapshot && t('dsh.stale')}</Alert></div>}
          {notice && !error && <div role="status"><Alert type="success">{notice}</Alert></div>}
          {catalog && !allowed && <Alert type="warning">{t(auth?.instance_id !== 'default' ? 'dsh.instanceMismatch' : 'dsh.mismatch')}</Alert>}
          {allowed && <p className="_dsh-hint">{t('dsh.identity')}</p>}
          <section className="_dsh-section" aria-label={t('dsh.project')}>
            <h3>{activeTeam ? t('dsh.team', { name: activeTeam.name }) : t('dsh.noTeam')}</h3>
            {!activeTeamId && <p className="_dsh-hint">{t('dsh.noTeamHint')}</p>}
            <label className="_dsh-field"><span>{t('dsh.project')}</span>
              <Select size="full" value={selected?.id ?? ''} onChange={setProjectId} disabled={!mutationAllowed || snapshot?.settings.agentSelection === false}
                placeholder={t('dsh.pickProject')} options={projects.map((project) => ({ value: project.id, text: activeTeamId ? project.name : `${project.name} · ${catalog?.teams.find((team) => team.id === project.teamId)?.name ?? project.teamId}` }))} />
            </label>
            {catalog && !projects.length && <p className="_dsh-hint">{t('dsh.noProjects')}</p>}
            <div className="_dsh-create">
              <label className="_dsh-field"><span>{t('dsh.createName')}</span>
                <Input size="full" value={name} onChange={setName} maxLength={120} disabled={!mutationAllowed || !activeTeamId} onKeyDown={(event) => { if (event.key === 'Enter') createProject(); }} />
              </label>
              <Button loading={busy === 'create'} disabled={!mutationAllowed || !activeTeamId || !name.trim() || snapshot?.settings.agentSelection === false} onClick={createProject}>{t('dsh.create')}</Button>
            </div>
            <p className="_dsh-hint">{t('dsh.createHint')}</p>
            {selected && <details><summary>{t('dsh.advanced')}</summary><dl className="_dsh-identifiers"><dt>{t('dsh.teamId')}</dt><dd>{selected.teamId}</dd><dt>{t('dsh.agentId')}</dt><dd>{selected.id}</dd></dl></details>}
          </section>
          {snapshot?.settings.agentSelection === false && <Alert type="info">{t('dsh.selectionDisabled')}</Alert>}
          {snapshot && !snapshot.settings.credentialConfigured && <Alert type="warning">{t('dsh.configRequired')}</Alert>}
          {snapshot && !snapshot.connector.online && <p>{t('dsh.offlineHint')}</p>}
          {!loading && !sessions.length && <p>{t('dsh.empty')}</p>}
          <div className="_dsh-sessions">
            {sessions.map((session) => {
              const binding = snapshot?.bindings.find((item) => item.enabled && item.sessionId === session.id);
              const parentBinding = snapshot?.bindings.find((item) => item.enabled && item.sessionId === session.parentSessionId);
              const same = !!binding && binding.agentId === selected?.id && binding.teamId === selected?.teamId;
              const locked = !!parentBinding && (parentBinding.agentId !== selected?.id || parentBinding.teamId !== selected?.teamId);
              const currentProject = catalog?.memories.find((project) => project.id === binding?.agentId && project.teamId === binding?.teamId);
              const wiki = autoWikiStatus(snapshot, binding);
              const canConnect = mutationAllowed && !!selected && session.eligible === true && session.live === true && snapshot?.connector.online && snapshot?.settings.credentialConfigured && snapshot?.settings.agentSelection !== false && !locked && !same;
              return <article key={session.id} className="_dsh-session" aria-label={session.title}>
                <div className="_dsh-session-heading"><h3>{session.memberName || session.title}</h3><Tag>{t(session.parentSessionId ? 'dsh.member' : 'dsh.root')}</Tag>{!session.live && <Tag theme="warning">{t('dsh.inactive')}</Tag>}</div>
                <dl className="_dsh-identifiers"><dt>{t('dsh.sessionId')}</dt><dd>{session.id}</dd>
                  {session.cwd && <><dt>{t('dsh.cwd')}</dt><dd>{session.cwd}</dd></>}
                </dl>
                {session.parentSessionId && <p className="_dsh-hint">{t('dsh.parent', { name: snapshot?.sessions.find((item) => item.id === session.parentSessionId)?.title ?? session.parentSessionId })} · <span className="_dsh-uuid">{session.parentSessionId}</span></p>}
                <p>{binding ? t('dsh.mapping', { name: currentProject?.name ?? binding.agentId }) : t('dsh.disconnected')}</p>
                <div aria-live="polite">
                  <span>{t('dsh.autoWiki.label')} </span><Tag theme={wiki.state === 'ready' && !wiki.error ? 'success' : wiki.error || wiki.state === 'attention' || wiki.state === 'generation_failed' ? 'error' : wiki.state === 'unavailable' || wiki.state === 'new' ? 'default' : 'warning'}>{t(`dsh.autoWiki.state.${wiki.state}`)}</Tag>
                  <p className="_dsh-hint">{t(`dsh.autoWiki.detail.${wiki.state}`)}</p>
                  {wiki.error && <p role="alert">{t(`dsh.autoWiki.error.${wiki.error}`)}</p>}
                </div>
                {parentBinding && <p className="_dsh-hint">{t('dsh.memberFollows')}</p>}
                <div className="_dsh-actions">
                  <Button type="primary" disabled={!canConnect} loading={busy === session.id} onClick={() => connect(session)}>{t(same ? 'dsh.connected' : binding ? 'dsh.switch' : 'dsh.connect')}</Button>
                  {binding && <Button disabled={!mutationAllowed} onClick={() => disconnect(binding)}>{t('dsh.disconnect')}</Button>}
                </div>
                <div className="_dsh-pipelines" aria-live="polite">
                  {(['raw', 'memory', 'skill'] as const).map((kind) => {
                    const state = pipelineState(binding, kind);
                    const report = binding?.status?.pipelines?.[kind];
                    return <div key={kind}><span>{t(`dsh.${kind}`)}</span><Tag theme={state === 'failed' ? 'error' : state === 'succeeded' ? 'success' : state === 'running' || state === 'queued' ? 'warning' : 'default'}>{t(`dsh.state.${state}`)}</Tag>
                      {report?.error && <p role="alert">{report.error}</p>}
                    </div>;
                  })}
                </div>
                {binding?.status && <p className="_dsh-hint">{t('dsh.rawDetail', { phase: binding.status.phase ?? t('dsh.unknown'), count: binding.status.confirmed ?? 0, time: date(binding.status.lastSync) })}</p>}
                {binding?.status?.error && <p role="alert">{binding.status.error}</p>}
              </article>;
            })}
          </div>
          <p className="_dsh-hint">{t('dsh.pipelineHint')}</p>
          <p className="_dsh-hint">{t('dsh.futureHint')} {t('dsh.revokeHint')}</p>
          {updatedAt && <p className="_dsh-hint">{t('dsh.updated', { time: date(updatedAt) })}</p>}
        </div>
      </Modal.Body>
      <Modal.Footer><Button disabled={!!busy} onClick={onClose}>{t('dsh.close')}</Button></Modal.Footer>
    </Modal>
  );
}
