// The web interface: sign-in, the sidebar and the sections of AD-4.
import { html, render, useState, useEffect, op, session, events, Toasts, useInterval } from './lib.js';
import { EndpointsPage, EndpointPage } from './endpoints.js';
import { ConnectionsPage, ConnectionPage, NewConnectionPage } from './connections.js';
import { ServersPage, ServerPage } from './servers.js';
import { FunctionsPage, FunctionPage } from './functions.js';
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

function Sidebar({ section, summary, onSignOut }) {
  const count = { approvals: summary.approvals_waiting, connections: summary.tools_to_review };
  const titles = { approvals: 'requests waiting', connections: 'tools to review' };
  const link = (id, label) => html`<a href="#/${id}" class=${section === id ? 'active' : ''}>
    <span>${label}</span>${count[id] ? html`<span class="count" title="${count[id]} ${titles[id]}">${count[id]}</span>` : ''}</a>`;
  return html`<aside class="sidebar">
    <div class="brand"><span class="brand-mark">g</span><span>grimbox</span></div>
    <nav class="nav">
      <div class="nav-group">MCP</div>
      ${link('endpoints', 'Endpoints')}
      ${link('connections', 'Connections')}
      ${link('servers', 'Servers')}
      <hr />
      ${link('functions', 'Functions')}
      <hr />
      ${link('approvals', 'Approvals')}
      ${link('journal', 'Journal')}
      <hr />
      ${link('settings', 'Settings')}
    </nav>
    <div class="sidebar-foot"><button class="btn ghost small" onClick=${onSignOut}>Sign out</button></div>
  </aside>`;
}

function Page({ route, refreshSummary }) {
  const { section, id } = route;
  const props = { id, refreshSummary };
  if (section === 'endpoints') return id ? html`<${EndpointPage} ...${props} />` : html`<${EndpointsPage} />`;
  if (section === 'connections') {
    if (id === 'new') return html`<${NewConnectionPage} />`;
    return id ? html`<${ConnectionPage} ...${props} />` : html`<${ConnectionsPage} />`;
  }
  if (section === 'servers') return id ? html`<${ServerPage} ...${props} />` : html`<${ServersPage} />`;
  if (section === 'functions') return id ? html`<${FunctionPage} ...${props} />` : html`<${FunctionsPage} />`;
  if (section === 'approvals') return html`<${ApprovalsPage} refreshSummary=${refreshSummary} />`;
  if (section === 'journal') return html`<${JournalPage} />`;
  if (section === 'settings') return html`<${SettingsPage} />`;
  return html`<div class="empty"><h3>Page not found</h3><a href="#/endpoints">Go to endpoints</a></div>`;
}

function Shell({ onSignOut }) {
  const route = useRoute();
  const [summary, setSummary] = useState({ approvals_waiting: 0, tools_to_review: 0 });
  const refreshSummary = () => op('summary_get').then(setSummary).catch(() => {});
  useEffect(() => { refreshSummary(); }, [route.section, route.id]);
  useInterval(refreshSummary, 4000);
  return html`<div class="app">
    <${Sidebar} section=${route.section} summary=${summary} onSignOut=${onSignOut} />
    <main class="main"><${Page} key=${`${route.section}/${route.id}`} route=${route} refreshSummary=${refreshSummary} /></main>
  </div>`;
}

function PasswordScreen({ onDone }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await session.open(password);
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
      <h1>Sign in</h1>
      <p class="muted">Enter the admin password.</p>
      ${error && html`<p class="error-box">${error}</p>`}
      <label class="field"><span>Password</span>
        <input type="password" name="password" autofocus required value=${password} onInput=${(e) => setPassword(e.target.value)} />
      </label>
      <div class="row-actions"><button class="btn primary" type="submit" disabled=${busy}>Sign in</button></div>
    </form>
  </div>`;
}

function App() {
  const [signedIn, setSignedIn] = useState();
  const check = () => session.state().then((s) => setSignedIn(s.signed_in)).catch(() => setSignedIn(false));
  useEffect(() => {
    check();
    const out = () => setSignedIn(false);
    events.addEventListener('signed-out', out);
    return () => events.removeEventListener('signed-out', out);
  }, []);
  const signOut = async () => { await session.close().catch(() => {}); check(); };
  if (signedIn === undefined) return null;
  return html`${signedIn ? html`<${Shell} onSignOut=${signOut} />` : html`<${PasswordScreen} onDone=${check} />`}
    <${Toasts} />`;
}

render(html`<${App} />`, document.getElementById('root'));
