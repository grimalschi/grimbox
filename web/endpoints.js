// Endpoints: the list, and the page of one endpoint with its connections and keys.
import {
  html, useState, op, useLoad, attempt, copy, Modal, Badge, CopyButton, PageHead, Loading, LoadError, Field,
  ago, plural, navigate, confirmAction, KindBadge, periodText,
} from './lib.js';

function NewEndpointModal({ onClose }) {
  const [name, setName] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    const r = await attempt(() => op('endpoint_create', { name }), 'Endpoint created');
    if (r) navigate(`#/endpoints/${r.id}`);
  };
  return html`<${Modal} title="New endpoint" onClose=${onClose}>
    <form onSubmit=${submit}>
      <${Field} label="Name" hint=${html`The address will end in <code>/mcp/${name || 'name'}</code>. Lowercase letters, digits, _ and -.`}>
        <input type="text" class="mono" name="name" autofocus required value=${name} onInput=${(e) => setName(e.target.value.trim())} placeholder="support" />
      <//>
      <div class="row-actions"><button type="button" class="btn" onClick=${onClose}>Cancel</button><button class="btn primary" type="submit">Create endpoint</button></div>
    </form>
  <//>`;
}

export function EndpointsPage() {
  const { data, error } = useLoad(() => op('endpoint_list'));
  const [creating, setCreating] = useState(false);
  return html`
    <${PageHead} title="Endpoints" sub="Each endpoint is an MCP server of its own: its own address, its own keys and its own set of connections. Agents connect to an endpoint like to any MCP server."
      actions=${html`<button class="btn primary" onClick=${() => setCreating(true)}>New endpoint</button>`} />
    ${error && html`<${LoadError} error=${error} />`}
    ${!data ? html`<${Loading} />` : !data.length ? html`<div class="table-wrap"><div class="empty">
        <h3>No endpoints yet</h3><p>Create an endpoint, attach connections to it and issue a key for an agent.</p>
        <button class="btn primary" onClick=${() => setCreating(true)}>New endpoint</button></div></div>`
      : html`<div class="table-wrap"><table>
        <thead><tr><th>Endpoint</th><th>Address</th><th>Connections</th><th>Keys</th><th>State</th></tr></thead>
        <tbody>${data.map((e) => html`<tr class=${e.enabled ? '' : 'dim'}>
          <td><a href="#/endpoints/${e.id}">${e.name}</a>${e.eval_code && html`<div class="line2">eval_code on</div>`}</td>
          <td><span class="address"><code class="mono">/mcp/${e.name}</code><${CopyButton} text=${e.url} /></span></td>
          <td>${plural(e.connections, 'connection')} · ${plural(e.tools, 'tool')}</td>
          <td>${plural(e.keys, 'key')}${e.oauth_access ? html` · ${e.oauth_access} through OAuth` : ''}</td>
          <td>${e.enabled ? html`<${Badge} kind="ok">Active<//>` : html`<${Badge}>Off<//>`}</td>
        </tr>`)}</tbody></table></div>`}
    ${creating && html`<${NewEndpointModal} onClose=${() => setCreating(false)} />`}`;
}

function AttachModal({ endpoint, onClose, onDone }) {
  const { data } = useLoad(() => op('connection_list'));
  const attached = new Set(endpoint.attachments.map((a) => a.connection_id));
  const options = (data || []).filter((c) => !attached.has(c.id));
  const [connectionId, setConnectionId] = useState('');
  const [prefix, setPrefix] = useState(null);
  const chosen = options.find((c) => String(c.id) === String(connectionId));
  const effectivePrefix = prefix ?? (chosen ? `${chosen.name}_` : '');
  const submit = async (e) => {
    e.preventDefault();
    if (await attempt(() => op('endpoint_attach', { endpoint_id: endpoint.id, connection_id: Number(connectionId), prefix: effectivePrefix }), 'Connection attached')) {
      onDone();
      onClose();
    }
  };
  return html`<${Modal} title="Attach a connection" onClose=${onClose}>
    ${data && !options.length ? html`<p class="muted">Every connection is already attached. <a href="#/connections/new">Create a connection</a> first.</p>
      <div class="row-actions"><button class="btn" onClick=${onClose}>Close</button></div>` : html`
    <form onSubmit=${submit}>
      <${Field} label="Connection">
        <select name="connection" required value=${connectionId} onChange=${(e) => { setConnectionId(e.target.value); setPrefix(null); }}>
          <option value="">Choose a connection…</option>
          ${options.map((c) => html`<option value=${c.id}>${c.name} (${c.server ? c.server.name : 'the hub itself'})</option>`)}
        </select>
      <//>
      <${Field} label="Prefix" hint=${html`Agents see each tool as the prefix followed by its name, for example <code>${effectivePrefix}${'search'}</code>.`}>
        <input type="text" class="mono" name="prefix" value=${effectivePrefix} onInput=${(e) => setPrefix(e.target.value)} />
      <//>
      <div class="row-actions"><button type="button" class="btn" onClick=${onClose}>Cancel</button><button class="btn primary" type="submit" disabled=${!connectionId}>Attach</button></div>
    </form>`}
  <//>`;
}

function IssueKeyModal({ endpoint, onClose, onDone }) {
  const [label, setLabel] = useState('');
  const [issued, setIssued] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    const r = await attempt(() => op('key_issue', { endpoint_id: endpoint.id, label }));
    if (r) { setIssued(r.key); onDone(); }
  };
  if (issued) {
    return html`<${Modal} title="Key issued" onClose=${onClose}>
      <p>Give this key to <b>${label}</b>. The agent sends it in the <code>Authorization</code> header. You can see it again on this page.</p>
      <div class="address" style="margin:10px 0 16px"><code class="mono" data-testid="issued-key">${issued}</code><${CopyButton} text=${issued} /></div>
      <div class="label">Example: Claude Code</div>
      <pre class="code">claude mcp add --transport http ${endpoint.name} ${endpoint.url} \\
  --header "Authorization: Bearer ${issued}"</pre>
      <div class="row-actions"><button class="btn primary" onClick=${onClose}>Done</button></div>
    <//>`;
  }
  return html`<${Modal} title="Issue a key" onClose=${onClose}>
    <form onSubmit=${submit}>
      <${Field} label="Label" hint="Who will use the key, for example the name of the agent. The journal shows it with every call.">
        <input type="text" name="label" autofocus required value=${label} onInput=${(e) => setLabel(e.target.value)} placeholder="Claude Code" />
      <//>
      <div class="row-actions"><button type="button" class="btn" onClick=${onClose}>Cancel</button><button class="btn primary" type="submit">Issue key</button></div>
    </form>
  <//>`;
}

// A key arrives masked; the hub shows it when the admin asks.
function KeyRow({ k, onRevoke }) {
  const [shown, setShown] = useState(null);
  const reveal = () => attempt(() => op('secret_show', { kind: 'key', id: k.id }));
  const toggle = async () => {
    if (shown) return setShown(null);
    const r = await reveal();
    if (r) setShown(r.value);
  };
  const copyKey = async () => { const r = await reveal(); if (r) copy(r.value); };
  return html`<tr>
    <td>${k.label}</td>
    <td class="nowrap"><span class="address"><code class="mono">${shown ?? k.key}</code>
      <button class="btn ghost small" onClick=${toggle}>${shown ? 'Hide' : 'Show'}</button>
      <button class="btn ghost small" onClick=${copyKey}>Copy</button></span></td>
    <td class="muted nowrap">${k.last_used_at ? ago(k.last_used_at) : 'never'}</td>
    <td style="text-align:right"><button class="btn danger small" onClick=${onRevoke}>Revoke</button></td>
  </tr>`;
}

function PrefixCell({ endpointId, a, onDone }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(a.prefix);
  const save = async (e) => {
    e.preventDefault();
    if (await attempt(() => op('endpoint_prefix_set', { endpoint_id: endpointId, connection_id: a.connection_id, prefix: value }), 'Prefix changed')) {
      setEditing(false);
      onDone();
    }
  };
  if (!editing) return html`<span class="address"><code class="mono">${a.prefix || '(none)'}</code><button class="btn ghost small" onClick=${() => setEditing(true)}>Change</button></span>`;
  return html`<form class="row" onSubmit=${save} style="max-width:280px">
    <input type="text" class="mono" value=${value} onInput=${(e) => setValue(e.target.value)} autofocus />
    <button class="btn small primary fixed" type="submit">Save</button><button type="button" class="btn small fixed" onClick=${() => { setEditing(false); setValue(a.prefix); }}>Cancel</button>
  </form>`;
}

function ruleText(r) {
  const parts = [];
  if (r.approval) parts.push('approval');
  if (r.schema) parts.push('schema');
  if (r.code) parts.push('code');
  if (r.rate_count) parts.push(`${r.rate_count}/${periodText(r.rate_period_s)}`);
  return `${r.tool}: ${parts.join(', ')}`;
}

export function EndpointPage({ id }) {
  const endpointId = Number(id);
  const { data: e, error, reload } = useLoad(() => op('endpoint_get', { id: endpointId }), [id]);
  const [modal, setModal] = useState('');
  const [name, setName] = useState(null);
  if (error) return html`<${LoadError} error=${error} />`;
  if (!e) return html`<${Loading} />`;
  const update = async (body, msg) => { if (await attempt(() => op('endpoint_update', { id: endpointId, ...body }), msg)) reload(); };
  const detach = async (a) => {
    if (!confirmAction(`Detach ${a.name}? Agents of this endpoint lose its tools.`)) return;
    if (await attempt(() => op('endpoint_detach', { endpoint_id: endpointId, connection_id: a.connection_id }), 'Connection detached')) reload();
  };
  const revoke = async (k) => {
    if (!confirmAction(`Revoke the key "${k.label}"? Agents using it lose access at once.`)) return;
    if (await attempt(() => op('key_revoke', { id: k.id }), 'Key revoked')) reload();
  };
  const revokeAccess = async (g) => {
    if (!confirmAction(`Revoke the access of "${g.application}"? It is refused at once.`)) return;
    if (await attempt(() => op('oauth_access_revoke', { id: g.id }), 'Access revoked')) reload();
  };
  const remove = async () => {
    if (!confirmAction(`Remove the endpoint ${e.name}? Its keys stop working. Connections are not affected.`)) return;
    if (await attempt(() => op('endpoint_remove', { id: endpointId }), 'Endpoint removed')) navigate('#/endpoints');
  };
  return html`
    <${PageHead} crumbs=${[{ label: 'Endpoints', href: '#/endpoints' }, { label: e.name }]} title=${e.name}
      badge=${e.enabled ? html`<${Badge} kind="ok">Active<//>` : html`<${Badge}>Off<//>`}
      actions=${html`<button class="btn" onClick=${() => update({ enabled: !e.enabled }, e.enabled ? 'Endpoint turned off' : 'Endpoint turned on')}>
        ${e.enabled ? 'Turn off endpoint' : 'Turn on endpoint'}</button>`} />
    <div class="address" style="margin:-8px 0 22px"><code class="mono" data-testid="endpoint-url">${e.url}</code><${CopyButton} text=${e.url} label="Copy" /></div>
    ${!e.enabled && html`<div class="alert warn">This endpoint is turned off. Agents cannot use it until it is turned on again.</div>`}
    ${e.clashes.length > 0 && html`<div class="alert warn">Some tools share a name, so only the first of each is offered: ${e.clashes.map((c) => `${c.name} (of ${c.kept}, not of ${c.hidden})`).join('; ')}. Change a prefix.</div>`}

    <div class="section-title">
      <div><h2>Connections</h2><div class="sub">Agents see the enabled tools of these connections. Which tools are enabled, and their rules, are set on each connection.</div></div>
      <button class="btn primary" onClick=${() => setModal('attach')}>Attach connection</button>
    </div>
    <div class="table-wrap">${e.attachments.length ? html`<table>
      <thead><tr><th>Connection</th><th>Server</th><th>Prefix</th><th>Tools</th><th>Rules on tools</th><th></th></tr></thead>
      <tbody>${e.attachments.map((a) => html`<tr>
        <td><a href="#/connections/${a.connection_id}">${a.name}</a></td>
        <td>${a.server_name ?? ''} <${KindBadge} kind=${a.server_kind ?? 'hub'} /></td>
        <td><${PrefixCell} endpointId=${endpointId} a=${a} onDone=${reload} /></td>
        <td class="nowrap">${a.tools_available} of ${a.tools_total}</td>
        <td>${a.rules.length ? a.rules.map((r) => html`<div class="small mono">${ruleText(r)}</div>`) : html`<span class="muted">none</span>`}</td>
        <td style="text-align:right"><button class="btn small" onClick=${() => detach(a)}>Detach</button></td>
      </tr>`)}</tbody></table>` : html`<div class="empty">No connections attached yet.</div>`}</div>

    <div class="card">
      <div class="card-head"><div><h2>Keys</h2><div class="sub">An agent sends a key in the Authorization header: <code>${'Bearer <key>'}</code>. Agents that support OAuth can instead connect with the address alone: they sign in with the admin password and get access to this endpoint only.</div></div>
        <button class="btn" onClick=${() => setModal('key')}>Issue key</button></div>
      ${e.keys.length ? html`<div class="table-wrap" style="margin:0"><table>
        <thead><tr><th>Label</th><th>Key</th><th>Last used</th><th></th></tr></thead>
        <tbody>${e.keys.map((k) => html`<${KeyRow} k=${k} onRevoke=${() => revoke(k)} />`)}</tbody></table></div>`
        : html`<p class="muted">No keys yet.</p>`}
      ${e.oauth_access.length > 0 && html`<h3 style="margin:18px 0 8px">Access through OAuth</h3>
        <div class="table-wrap" style="margin:0" data-testid="oauth-access"><table>
        <thead><tr><th>Application</th><th>Granted</th><th>Last used</th><th></th></tr></thead>
        <tbody>${e.oauth_access.map((g) => html`<tr>
          <td>${g.application}</td>
          <td class="muted nowrap">${ago(g.created_at)}</td>
          <td class="muted nowrap">${g.last_used_at ? ago(g.last_used_at) : 'never'}</td>
          <td style="text-align:right"><button class="btn danger small" onClick=${() => revokeAccess(g)}>Revoke</button></td>
        </tr>`)}</tbody></table></div>`}
    </div>

    <div class="grid2">
      <div class="card">
        <div class="card-head"><div><h2>What agents see</h2><div class="sub">${plural(e.offered.length + (e.eval_code ? 1 : 0), 'tool')} offered at this address.</div></div></div>
        ${e.offered.map((t) => html`<div style="margin-bottom:6px"><code class="mono">${t.name}</code> <span class="muted small">${t.connection}</span></div>`)}
        ${e.eval_code && html`<div style="margin-bottom:6px"><code class="mono">eval_code</code> <span class="muted small">runs Python that calls the tools above</span></div>`}
        ${!e.offered.length && !e.eval_code && html`<p class="muted">Nothing yet. Attach a connection and enable its tools.</p>`}
      </div>
      <div>
        <div class="card">
          <h2 style="margin-bottom:12px">eval_code</h2>
          <label class="check"><input type="checkbox" name="eval_code" checked=${e.eval_code}
            onChange=${(ev) => update({ eval_code: ev.target.checked }, ev.target.checked ? 'eval_code turned on' : 'eval_code turned off')} />
            <span>Let agents run Python code that calls the tools of this endpoint</span></label>
          <div class="hint">Offered in addition to the tools. Every call the code makes passes the same rules and is recorded in the journal. 30 seconds, 128 MB, at most 50 tool calls per run; no network.</div>
        </div>
        <div class="card">
          <h2 style="margin-bottom:12px">Name and removal</h2>
          <form class="row" onSubmit=${(ev) => { ev.preventDefault(); update({ name: name ?? e.name }, 'Endpoint renamed'); }}>
            <input type="text" class="mono" value=${name ?? e.name} onInput=${(ev) => setName(ev.target.value)} />
            <button class="btn fixed" type="submit">Rename</button>
          </form>
          <div class="hint">Renaming changes the address; agents have to be given the new one.</div>
          <div class="row-actions" style="justify-content:flex-start;margin-top:14px"><button type="button" class="btn danger small" onClick=${remove}>Remove endpoint</button></div>
        </div>
      </div>
    </div>
    ${modal === 'attach' && html`<${AttachModal} endpoint=${e} onClose=${() => setModal('')} onDone=${reload} />`}
    ${modal === 'key' && html`<${IssueKeyModal} endpoint=${e} onClose=${() => setModal('')} onDone=${reload} />`}`;
}

