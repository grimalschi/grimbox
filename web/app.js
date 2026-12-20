// The web interface: sign-in, the sidebar and the sections of AD-4.
import { html, render, useState, useEffect, api, events, Toasts, useInterval } from './lib.js';
import { EndpointsPage, EndpointPage } from './endpoints.js';
import { ConnectionsPage, ConnectionPage, NewConnectionPage } from './connections.js';
import { ServersPage, ServerPage } from './servers.js';
import { ApprovalsPage } from './approvals.js';
import { JournalPage } from './journal.js';
import { SettingsPage } from './settings.js';

function parseRoute() {
  const parts = (window.location.hash.replace(/^#\/?/, '').split('?')[0] || 'endpoints').split('/');
  return { section: parts[0], id: parts[1] };
}

function useRoute() {
  const [route, setRoute] = useState(parseRoute());
  useEffect(() => {
    const on = () => { setRoute(parseRoute()); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

const SECTIONS = [
  ['endpoints', 'Endpoints'],
  ['connections', 'Connections'],
  ['servers', 'Servers'],
  ['approvals', 'Approvals'],
  ['journal', 'Journal'],
];

function Sidebar({ section, summary, onSignOut }) {
  const count = { approvals: summary.approvals_waiting, connections: summary.tools_to_review };
  const titles = { approvals: 'requests waiting', connections: 'tools to review' };
  return html`<aside class="sidebar">
    <div class="brand"><span class="brand-mark">g</span><span>grimbox</span></div>
    <nav class="nav">
      ${SECTIONS.map(([id, label]) => html`<a href="#/${id}" class=${section === id ? 'active' : ''}>
        <span>${label}</span>${count[id] ? html`<span class="count" title="${count[id]} ${titles[id]}">${count[id]}</span>` : ''}</a>`)}
      <hr />
      <a href="#/settings" class=${section === 'settings' ? 'active' : ''}><span>Settings</span></a>
    </nav>
    <div class="sidebar-foot"><button class="btn ghost small" onClick=${onSignOut}>Sign out</button></div>
  </aside>`;
}

function Page({ route, summary, refreshSummary }) {
  const { section, id } = route;
  const props = { id, refreshSummary };
  if (section === 'endpoints') return id ? html`<${EndpointPage} ...${props} />` : html`<${EndpointsPage} />`;
  if (section === 'connections') {
    if (id === 'new') return html`<${NewConnectionPage} />`;
    return id ? html`<${ConnectionPage} ...${props} />` : html`<${ConnectionsPage} />`;
  }
  if (section === 'servers') return id ? html`<${ServerPage} ...${props} />` : html`<${ServersPage} />`;
  if (section === 'approvals') return html`<${ApprovalsPage} summary=${summary} refreshSummary=${refreshSummary} />`;
  if (section === 'journal') return html`<${JournalPage} />`;
  if (section === 'settings') return html`<${SettingsPage} />`;
  return html`<div class="empty"><h3>Page not found</h3><a href="#/endpoints">Go to endpoints</a></div>`;
}

function Shell({ onSignOut }) {
  const route = useRoute();
  const [summary, setSummary] = useState({ approvals_waiting: 0, tools_to_review: 0 });
  const refreshSummary = () => api('GET', '/api/summary').then(setSummary).catch(() => {});
  useEffect(() => { refreshSummary(); }, [route.section, route.id]);
  useInterval(refreshSummary, 4000);
  return html`<div class="app">
    <${Sidebar} section=${route.section} summary=${summary} onSignOut=${onSignOut} />
    <main class="main"><${Page} key=${`${route.section}/${route.id}`} route=${route} summary=${summary} refreshSummary=${refreshSummary} /></main>
  </div>`;
}

function PasswordScreen({ firstTime, onDone }) {
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (firstTime && password !== repeat) return setError('The two passwords are not the same.');
    setBusy(true);
    try {
      await api('POST', firstTime ? '/api/setup' : '/api/login', { password });
      onDone();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return html`<div style="display:grid;place-items:center;min-height:100vh;padding:24px">
    <form class="standalone-card" onSubmit=${submit}>
      <div class="brand"><span class="brand-mark">g</span><span>grimbox</span></div>
      <h1>${firstTime ? 'Set the admin password' : 'Sign in'}</h1>
      <p class="muted">${firstTime
        ? 'This is the first start of the hub. Choose the password that protects its administration. You also enter it when an agent signs in to an endpoint with OAuth.'
        : 'Enter the admin password.'}</p>
      ${error && html`<p class="error-box">${error}</p>`}
      <label class="field"><span>Password</span>
        <input type="password" name="password" autofocus required value=${password} onInput=${(e) => setPassword(e.target.value)} />
        ${firstTime && html`<div class="hint">At least 8 characters.</div>`}
      </label>
      ${firstTime && html`<label class="field"><span>Repeat the password</span>
        <input type="password" name="repeat" required value=${repeat} onInput=${(e) => setRepeat(e.target.value)} /></label>`}
      <div class="row-actions"><button class="btn primary" type="submit" disabled=${busy}>${firstTime ? 'Set password and continue' : 'Sign in'}</button></div>
    </form>
  </div>`;
}

function App() {
  const [session, setSession] = useState();
  const check = () => api('GET', '/api/session').then(setSession).catch(() => setSession({ password_set: true, signed_in: false }));
  useEffect(() => {
    check();
    const out = () => setSession((s) => ({ ...(s || {}), password_set: true, signed_in: false }));
    events.addEventListener('signed-out', out);
    return () => events.removeEventListener('signed-out', out);
  }, []);
  const signOut = async () => { await api('POST', '/api/logout').catch(() => {}); check(); };
  if (!session) return null;
  return html`${session.signed_in
    ? html`<${Shell} onSignOut=${signOut} />`
    : html`<${PasswordScreen} firstTime=${!session.password_set} onDone=${check} />`}
    <${Toasts} />`;
}

render(html`<${App} />`, document.getElementById('root'));
