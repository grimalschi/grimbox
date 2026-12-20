// Connections: the list, creating one, and the page of one connection with values, tools and rules.
import {
  html, useState, useEffect, op, useLoad, attempt, Badge, PageHead, Loading, LoadError, Field, SecretInput, CodeArea,
  plural, navigate, confirmAction, RunState, KindBadge, periodText, useInterval,
} from './lib.js';
import { SignInTerminal } from './terminal.js';

export function ConnectionsPage() {
  const { data, error } = useLoad(() => op('connection_list'));
  return html`
    <${PageHead} title="Connections" sub="A connection is a server plus everything of one use of it: values and secrets, its own data, which tools are enabled and the rules on them. Connections are attached to endpoints."
      actions=${html`<a class="btn primary" href="#/connections/new">New connection</a>`} />
    ${error && html`<${LoadError} error=${error} />`}
    ${!data ? html`<${Loading} />` : !data.length ? html`<div class="table-wrap"><div class="empty">
        <h3>No connections yet</h3><p>A connection runs or reaches a server with your values and reads its tools.</p>
        <a class="btn primary" href="#/connections/new">New connection</a></div></div>`
      : html`<div class="table-wrap"><table>
        <thead><tr><th>Connection</th><th>Server</th><th>State</th><th>Tools</th><th>Rules</th><th>In endpoints</th></tr></thead>
        <tbody>${data.map((c) => html`<tr>
          <td><a href="#/connections/${c.id}">${c.name}</a>${c.error && html`<div class="line2" style="color:var(--red)">${c.error.split('\n')[0].slice(0, 90)}</div>`}</td>
          <td>${c.server ? html`${c.server.name} <${KindBadge} kind=${c.server.kind} /><div class="line2 mono">${c.server.source}</div>` : html`<${KindBadge} kind="hub" /><div class="line2">Its tools are the operations of the hub.</div>`}</td>
          <td><${RunState} state=${c.state} error=${c.error} signinNeeded=${c.signin_needed} /></td>
          <td class="nowrap">${c.tools_available} of ${c.tools_total} enabled
            ${c.tools_to_review > 0 && html`<div><${Badge} kind="warn">${c.tools_to_review} to review<//></div>`}</td>
          <td>${c.rules ? plural(c.rules, 'tool') + ' with rules' : html`<span class="muted">none</span>`}</td>
          <td>${c.endpoints.length ? c.endpoints.map((e, i) => html`${i ? ', ' : ''}<a href="#/endpoints/${e.id}">${e.name}</a>`) : html`<span class="muted">none</span>`}</td>
        </tr>`)}</tbody></table></div>`}`;
}

// `reveal` fetches a stored secret, which arrives masked, when the admin asks to see it.
function ValueInputs({ fields, values, setValues, reveal }) {
  if (!fields.length) return html`<p class="muted">This server declares no fields.</p>`;
  const set = (name, v) => setValues({ ...values, [name]: v });
  return fields.map((f) => html`<${Field} label=${html`${f.name}${f.required ? html` <span style="color:var(--red)">*</span>` : ''}${f.secret ? html` <${Badge} kind="warn">secret<//>` : ''}`}
    hint=${f.description}>
    ${f.secret
      ? html`<${SecretInput} name=${`value-${f.name}`} value=${values[f.name] ?? ''} placeholder=${f.default ? `default: ${f.default}` : ''} onInput=${(v) => set(f.name, v)}
          reveal=${reveal && (() => reveal(f.name))} />`
      : html`<input type="text" class="mono" name=${`value-${f.name}`} value=${values[f.name] ?? ''} placeholder=${f.default ? `default: ${f.default}` : ''} onInput=${(e) => set(f.name, e.target.value)} />`}
  <//>`);
}

export function NewConnectionPage() {
  const { data: servers } = useLoad(() => op('server_list'));
  const preselect = new URLSearchParams(location.hash.split('?')[1] || '').get('server');
  const [serverId, setServerId] = useState(preselect || '');
  const [name, setName] = useState('');
  const [values, setValues] = useState({});
  const [busy, setBusy] = useState(false);
  const server = (servers || []).find((s) => String(s.id) === String(serverId));
  const suggest = (s) => s.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^[^a-z]+|_+$/g, '').slice(0, 40) || 'connection';
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    const r = await attempt(() => op('connection_create', { name: name || suggest(server), server_id: Number(serverId), values }));
    setBusy(false);
    if (r) navigate(`#/connections/${r.id}`);
  };
  return html`
    <${PageHead} crumbs=${[{ label: 'Connections', href: '#/connections' }, { label: 'New' }]} title="New connection"
      sub="Supply the values; the hub then starts or reaches the server and reads its tools. The tools arrive turned off: you review and enable them next." />
    ${servers && !servers.length ? html`<div class="alert info">There are no servers yet. <a href="#/servers/new">Add a server</a> first.</div>` : html`
    <form class="card" style="max-width:760px" onSubmit=${submit}>
      <${Field} label="Server">
        <select name="server" required value=${serverId} onChange=${(e) => { setServerId(e.target.value); setValues({}); }}>
          <option value="">Choose a server…</option>
          ${(servers || []).map((s) => html`<option value=${s.id}>${s.name} (${s.kind}: ${s.source})</option>`)}
        </select>
      <//>
      ${server && html`
        <${Field} label="Name" hint="Lowercase letters, digits, _ and -. Endpoints show its tools as <name>_<tool> unless you choose another prefix.">
          <input type="text" class="mono" name="name" value=${name} placeholder=${suggest(server)} onInput=${(e) => setName(e.target.value.trim())} />
        <//>
        <h3 style="margin-top:20px">Values</h3>
        <${ValueInputs} fields=${server.fields} values=${values} setValues=${setValues} />
        <div class="row-actions">
          ${busy && html`<span class="muted small" style="margin-right:auto"><span class="spinner"></span> Starting the server and reading its tools… A files server is built first, which can take a while.</span>`}
          <a class="btn" href="#/connections">Cancel</a>
          <button class="btn primary" type="submit" disabled=${busy}>Create and read tools</button>
        </div>`}
    </form>`}`;
}

// ---------- the page of one connection ----------

function OAuthCard({ c, reload }) {
  const [clientId, setClientId] = useState(c.oauth.client_id);
  const [clientSecret, setClientSecret] = useState(c.oauth.client_secret);
  const [manual, setManual] = useState(!!c.oauth.client_id);
  const signIn = async () => {
    const r = await attempt(() => op('connection_oauth_start', { id: c.id }));
    if (r) window.location.href = r.authorization_url;
  };
  const saveClient = async (e) => {
    e.preventDefault();
    if (await attempt(() => op('connection_oauth_client_set', { id: c.id, client_id: clientId, client_secret: clientSecret }), 'Client saved')) reload();
  };
  return html`<div class="card">
    <div class="card-head"><div><h2>Sign-in to the remote server</h2>
      <div class="sub">${c.oauth.needed ? 'The remote server requires OAuth sign-in. You sign in in this browser; the hub keeps the tokens with this connection and renews them.'
        : c.oauth.signed_in ? 'Signed in with OAuth. The hub renews access by itself.' : 'If the remote server requires OAuth, sign in here.'}</div></div>
      <div class="actions">${c.oauth.signed_in && !c.oauth.needed ? html`<${Badge} kind="ok">Signed in<//>` : ''}
        <button class="btn ${c.oauth.needed ? 'primary' : ''}" onClick=${signIn}>${c.oauth.signed_in ? 'Sign in again' : 'Sign in'}</button></div>
    </div>
    <label class="check"><input type="checkbox" checked=${manual} onChange=${(e) => setManual(e.target.checked)} />
      <span>The authorization server does not allow automatic registration: use a client I registered myself</span></label>
    ${manual && html`<form onSubmit=${saveClient} style="margin-top:12px">
      <div class="grid2">
        <${Field} label="Client ID"><input type="text" class="mono" value=${clientId} onInput=${(e) => setClientId(e.target.value)} /><//>
        <${Field} label="Client secret (if any)"><${SecretInput} value=${clientSecret} onInput=${setClientSecret}
          reveal=${() => op('secret_show', { kind: 'connection_oauth_client_secret', id: c.id })} /><//>
      </div>
      <div class="hint">Register the redirect address <code>${c.oauth.redirect_url}</code> with the authorization server.</div>
      <div class="row-actions"><button class="btn" type="submit">Save client</button></div>
    </form>`}
  </div>`;
}

function ValuesCard({ c, reload }) {
  const [values, setValues] = useState(c.values);
  const [name, setName] = useState(c.name);
  useEffect(() => { setValues(c.values); setName(c.name); }, [c.id]);
  const save = async (e) => {
    e.preventDefault();
    if (await attempt(() => op('connection_update', { id: c.id, name, values }), 'Saved')) reload();
  };
  return html`<form class="card" onSubmit=${save}>
    <div class="card-head"><div><h2>Values</h2><div class="sub">Secrets are never shown to agents. Saving changed values stops the running server; the next call starts it with them.</div></div></div>
    <${Field} label="Connection name"><input type="text" class="mono" name="connection-name" value=${name} onInput=${(e) => setName(e.target.value)} /><//>
    <${ValueInputs} fields=${c.fields} values=${values} setValues=${setValues}
      reveal=${(field) => op('secret_show', { kind: 'connection_value', id: c.id, name: field })} />
    <div class="row-actions"><button class="btn primary" type="submit">Save values</button></div>
  </form>`;
}

function toolStatus(t) {
  if (t.missing) return ['', 'missing'];
  if (!t.confirmed) return ['info', 'new'];
  if (t.pending) return ['warn', 'changed'];
  return null;
}

function ruleTags(t) {
  const r = [];
  if (t.approval) r.push('approval');
  if (t.rate_count) r.push(`${t.rate_count}/${periodText(t.rate_period_s)}`);
  if (t.rule_schema) r.push('schema');
  if (t.rule_code) r.push('code');
  return r;
}

function ToolList({ c, selected, select, reload }) {
  const toReview = c.tools.filter((t) => !t.missing && (!t.confirmed || t.pending)).length;
  const enabled = c.tools.filter((t) => t.enabled && !t.missing).length;
  const bulk = async (name, names, msg) => { if (await attempt(() => op(name, names ? { connection_id: c.id, names } : { connection_id: c.id }), msg)) reload(); };
  const toggle = async (t, on) => bulk(on ? 'tool_enable' : 'tool_disable', [t.name], on ? `${t.name} enabled` : `${t.name} disabled`);
  // A confirmation says which definitions were on the page; if the server has reported others since, the page shows them.
  const confirmAll = async () => { await attempt(() => op('tool_confirm', { connection_id: c.id, review: c.review }), 'All definitions confirmed'); reload(); };
  return html`<div class="card">
    <div class="card-head"><h2>Tools</h2><span class="muted small">${enabled} of ${c.tools.filter((t) => !t.missing).length} enabled</span></div>
    ${c.tools.length > 0 && html`<div class="bulk">
      ${toReview > 0 && html`<button class="btn small primary" onClick=${confirmAll}>Confirm all (${toReview})</button>`}
      <button class="btn small" onClick=${() => bulk('tool_enable', null, 'Confirmed tools enabled')}>Enable all</button>
      <button class="btn small" onClick=${() => bulk('tool_disable', null, 'All tools disabled')}>Disable all</button>
    </div>`}
    ${!c.tools.length && html`<p class="muted">No tools known yet. They are read when the server starts.</p>`}
    <div class="tool-list">${c.tools.map((t) => {
      const st = toolStatus(t);
      return html`<div class="tool-item ${selected === t.name ? 'selected' : ''} ${t.missing ? 'missing' : ''}" onClick=${() => select(t.name)} data-tool=${t.name}>
        <input type="checkbox" aria-label=${`Enable ${t.name}`} checked=${t.enabled} disabled=${!t.confirmed || t.missing}
          title=${!t.confirmed ? 'Confirm the definition first' : t.enabled ? 'Disable' : 'Enable'}
          onClick=${(e) => e.stopPropagation()} onChange=${(e) => toggle(t, e.target.checked)} />
        <span class="name">${t.name}</span>
        <span class="badges">${st && html`<${Badge} kind=${st[0]}>${st[1]}<//>`}${ruleTags(t).map((r) => html`<span class="small" style="color:var(--amber)">${r}</span>`)}</span>
      </div>`;
    })}</div>
  </div>`;
}

function describeProperty(p) {
  if (!p || typeof p !== 'object') return '';
  const parts = [];
  if (p.type) parts.push(Array.isArray(p.type) ? p.type.join(' | ') : p.type);
  if (p.enum) parts.push(`one of ${p.enum.map((x) => JSON.stringify(x)).join(', ')}`);
  if (p.maxLength !== undefined) parts.push(`up to ${p.maxLength} characters`);
  if (p.minimum !== undefined) parts.push(`≥ ${p.minimum}`);
  if (p.maximum !== undefined) parts.push(`≤ ${p.maximum}`);
  if (p.pattern) parts.push(`matches ${p.pattern}`);
  if (p.description) parts.push(p.description);
  return parts.join(', ');
}

function Parameters({ t }) {
  const schema = t.rule_schema || t.definition.inputSchema || {};
  const props = Object.entries(schema.properties || {});
  const required = new Set(schema.required || []);
  if (!props.length) return html`<p class="muted small">No parameters.</p>`;
  return html`<div class="table-wrap" style="margin-bottom:0"><table>
    <thead><tr><th>Parameter</th><th>Where it comes from</th><th>Value or restriction</th></tr></thead>
    <tbody>${props.map(([name, p]) => html`<tr>
      <td class="mono">${name}${required.has(name) && !(p && 'const' in p) ? html`<span style="color:var(--red)"> *</span>` : ''}</td>
      <td>${p && 'const' in p ? html`<${Badge}>Fixed<//>` : html`<${Badge} kind="info">From the agent<//>`}</td>
      <td>${p && 'const' in p ? html`<code class="mono">${JSON.stringify(p.const)}</code>` : describeProperty(p)}</td>
    </tr>`)}</tbody></table></div>`;
}

const PERIODS = [[60, 'per minute'], [3600, 'per hour'], [86400, 'per day']];

function RulesForm({ c, t, reload }) {
  const [schema, setSchema] = useState(t.rule_schema ? JSON.stringify(t.rule_schema, null, 2) : '');
  const [code, setCode] = useState(t.rule_code || '');
  const [count, setCount] = useState(t.rate_count ?? '');
  const [period, setPeriod] = useState(t.rate_period_s || 3600);
  const [approval, setApproval] = useState(t.approval);
  const periods = PERIODS.some(([s]) => s === period) ? PERIODS : [...PERIODS, [period, `per ${periodText(period)}`]];
  const save = async (e) => {
    e.preventDefault();
    let narrowed = null;
    if (schema.trim()) {
      try { narrowed = JSON.parse(schema); } catch { return attempt(() => { throw new Error('The narrowed schema is not valid JSON.'); }); }
    }
    const rules = { rule_schema: narrowed, rule_code: code.trim() ? code : null, rate_count: count === '' ? null : Number(count), rate_period_s: Number(period), approval };
    if (await attempt(() => op('tool_rules_set', { connection_id: c.id, name: t.name, ...rules }), `Rules of ${t.name} saved`)) reload();
  };
  return html`<form onSubmit=${save} data-testid="rules-form">
    <div class="rule-block">
      <h3>Restriction by schema</h3>
      <p class="muted small">A narrowed JSON Schema for the arguments. Agents see it instead of the original. A top-level property with <code>const</code> is a fixed value: agents do not see it, and the hub adds it to every call.</p>
      <${CodeArea} name="rule-schema" value=${schema} onInput=${setSchema} rows="8" placeholder="No restriction" />
      <div class="row-actions" style="justify-content:flex-start"><button type="button" class="btn small" onClick=${() => setSchema(JSON.stringify(t.definition.inputSchema, null, 2))}>Start from the original schema</button>
        ${schema && html`<button type="button" class="btn small ghost" onClick=${() => setSchema('')}>Remove</button>`}</div>
    </div>
    <div class="rule-block">
      <h3>Restriction by code</h3>
      <p class="muted small">Python that sees <code>tool</code> and <code>arguments</code> (fixed values included). To refuse a call, <code>return</code> a text: the agent receives it. Returning nothing allows the call. Errors and limits (2 s, 32 MB) refuse.</p>
      <${CodeArea} name="rule-code" value=${code} onInput=${setCode} rows="6"
        placeholder=${'if "@all" in arguments.get("text", ""):\n    return "@all is not allowed."'} />
    </div>
    <div class="rule-block">
      <h3>Rate limit</h3>
      <div class="row" style="max-width:420px">
        <input type="number" min="1" name="rate-count" placeholder="No limit" value=${count} onInput=${(e) => setCount(e.target.value)} />
        <select name="rate-period" value=${period} onChange=${(e) => setPeriod(Number(e.target.value))}>
          ${periods.map(([s, label]) => html`<option value=${s}>${label}</option>`)}
        </select>
      </div>
      <div class="hint">Counted back from the present moment, shared by every endpoint and key.</div>
    </div>
    <div class="rule-block">
      <h3>Approval</h3>
      <div class="radio-cards">
        <label class="radio-card ${!approval ? 'on' : ''}"><input type="radio" name="approval" checked=${!approval} onChange=${() => setApproval(false)} /> Not needed</label>
        <label class="radio-card ${approval ? 'on' : ''}"><input type="radio" name="approval" checked=${approval} onChange=${() => setApproval(true)} /> Required for every call</label>
      </div>
      <div class="hint">Who is asked is set for the whole connection, under Approvals on this page.</div>
    </div>
    <div class="row-actions"><button class="btn primary" type="submit">Save rules</button></div>
  </form>`;
}

const FIELD_LABEL = { title: 'Title', description: 'Description', inputSchema: 'Input schema', outputSchema: 'Output schema', annotations: 'Annotations' };

function DefinitionDiff({ before, after }) {
  const keys = Object.keys(FIELD_LABEL).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  const show = (v) => (v === undefined ? '(none)' : typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  return html`<div style="margin-top:10px">${keys.map((k) => html`<div style="margin-bottom:10px">
    <div class="label">${FIELD_LABEL[k]}</div>
    <div class="diff">
      <div><div class="small muted">Confirmed</div><pre class="code light">${show(before[k])}</pre></div>
      <div><div class="small muted">Reported now</div><pre class="code light">${show(after[k])}</pre></div>
    </div></div>`)}</div>`;
}

function ToolDetail({ c, t, reload }) {
  const one = { connection_id: c.id, names: [t.name] };
  const confirm = async () => { await attempt(() => op('tool_confirm', { ...one, review: c.review }), `${t.name} confirmed`); reload(); };
  const enable = async (on) => { if (await attempt(() => op(on ? 'tool_enable' : 'tool_disable', one), on ? `${t.name} enabled` : `${t.name} disabled`)) reload(); };
  const st = toolStatus(t);
  const d = t.definition;
  const p = t.pending;
  return html`<div class="card" data-testid="tool-detail">
    <div class="card-head">
      <div class="title-row"><span class="tool-title">${t.name}</span>${st && html`<${Badge} kind=${st[0]}>${st[1]}<//>`}
        ${t.available ? html`<${Badge} kind="ok">available to agents<//>` : ''}</div>
      ${t.confirmed && !t.missing && html`<label class="check"><input type="checkbox" checked=${t.enabled} onChange=${(e) => enable(e.target.checked)} /> Enabled</label>`}
    </div>
    ${d.title && html`<p><b>${d.title}</b></p>`}
    ${t.missing && html`<div class="alert warn">The server no longer reports this tool. It cannot be called.</div>`}
    ${!t.confirmed && !t.missing && html`<div class="alert info">The server reported this tool for the first time. Review its definition and confirm it; then enable it.
      <div class="row-actions"><button class="btn primary small" onClick=${confirm}>Confirm definition</button></div></div>`}
    ${p && html`<div class="alert warn">The server now reports a different definition. Agents cannot use this tool until you confirm the new one; until then the confirmed one below is kept.
      <${DefinitionDiff} before=${d} after=${p} />
      <div class="row-actions"><button class="btn primary small" onClick=${confirm}>Confirm new definition</button></div></div>`}
    <p>${d.description || html`<span class="muted">No description.</span>`}</p>
    ${d.annotations && html`<div class="badges" style="margin-bottom:10px">${Object.entries(d.annotations).filter(([, v]) => v !== undefined).map(([k, v]) => html`<${Badge} kind="mono">${k}: ${String(v)}<//>`)}</div>`}
    <h3 style="margin-top:14px">Parameters</h3>
    <${Parameters} t=${t} />
    <details style="margin-top:10px"><summary class="small muted" style="cursor:pointer">Definition as stored (JSON)</summary>
      <pre class="code light" style="margin-top:8px">${JSON.stringify(d, null, 2)}</pre></details>
    <${RulesForm} key=${t.id + ':' + JSON.stringify([t.rule_schema, t.rule_code, t.rate_count, t.rate_period_s, t.approval])} c=${c} t=${t} reload=${reload} />
  </div>`;
}

// CON-11: one function receives the approval requests for all tools of the connection.
function ApprovalCard({ c, reload }) {
  const { data: functions } = useLoad(() => op('function_list'));
  const choose = async (value) => {
    const approval_function_id = value === '' ? null : Number(value);
    if (await attempt(() => op('connection_update', { id: c.id, approval_function_id }), 'Saved')) reload();
  };
  return html`<div class="card">
    <h2 style="margin-bottom:6px">Approvals</h2>
    <p class="muted small">A call of a tool that requires approval waits on the Approvals page until someone decides it. A function can be told about each request as well: it decides itself or asks a person, for example in a messenger.</p>
    <${Field} label="Approval function">
      <select name="approval-function" value=${c.approval_function_id ?? ''} onChange=${(e) => choose(e.target.value)}>
        <option value="">None</option>
        ${(functions || []).map((f) => html`<option value=${f.id}>${f.name}</option>`)}
      </select>
    <//>
  </div>`;
}

export function ConnectionPage({ id, refreshSummary }) {
  const connectionId = Number(id);
  const { data: c, error, reload: load } = useLoad(() => op('connection_get', { id: connectionId }), [id]);
  const reload = () => { load(); refreshSummary?.(); };
  const [selected, setSelected] = useState(null);
  const [terminal, setTerminal] = useState(false);
  const [busy, setBusy] = useState(false);
  useInterval(() => { if (!busy && !terminal) load(); }, 5000);
  if (error) return html`<${LoadError} error=${error} />`;
  if (!c) return html`<${Loading} />`;
  const current = c.tools.find((t) => t.name === selected) || c.tools.find((t) => !t.missing && (!t.confirmed || t.pending)) || c.tools[0];
  const start = async () => {
    setBusy(true);
    await attempt(() => op('connection_restart', { id: connectionId }));
    setBusy(false);
    reload();
  };
  const remove = async () => {
    if (!confirmAction(`Remove the connection ${c.name}? Its server is stopped and its data folder is deleted.`)) return;
    if (await attempt(() => op('connection_remove', { id: connectionId }), 'Connection removed')) navigate('#/connections');
  };
  const inEndpoints = c.endpoints.length ? html` · in ${c.endpoints.map((e, i) => html`${i ? ', ' : ''}<a href="#/endpoints/${e.id}">${e.name}</a>`)}` : ' · not in any endpoint';
  // AD-9: the hub's own connection has no server; its tools are the operations.
  const server = c.server;
  return html`
    <${PageHead} crumbs=${[{ label: 'Connections', href: '#/connections' }, { label: c.name }]} title=${c.name}
      badge=${html`<${RunState} state=${c.state} error=${c.error} signinNeeded=${c.signin_needed} />`}
      sub=${server ? html`Server <a href="#/servers/${server.id}">${server.name}</a> <${KindBadge} kind=${server.kind} />${inEndpoints}`
        : html`<${KindBadge} kind="hub" /> Its tools are the operations of the hub: whatever this page lets an agent call, the agent can do to the hub.${inEndpoints}`}
      actions=${server && html`<button class="btn" onClick=${start} disabled=${busy}>${busy ? html`<span class="spinner"></span> Starting…` : 'Restart and read tools'}</button>`} />
    ${c.error && !c.signin_needed && html`<div class="alert bad" data-testid="connection-error"><b>The server could not be started or reached.</b> Correct the values and try again.
      <pre>${c.error}</pre><div class="row-actions"><button class="btn small" onClick=${start} disabled=${busy}>Try again</button></div></div>`}
    ${c.oauth && (c.oauth.needed || c.oauth.signed_in || c.oauth.client_id || c.error) && html`<${OAuthCard} c=${c} reload=${reload} />`}

    <div class="split">
      <div>
        <${ToolList} c=${c} selected=${current?.name} select=${setSelected} reload=${reload} />
        ${server?.signin && html`<div class="card">
          <h2 style="margin-bottom:6px">Sign-in to the service</h2>
          <p class="muted small">Runs the server's sign-in command in this connection's container, instead of the server. What it keeps in the connection's data stays after the server sleeps. Calls wait meanwhile.</p>
          ${!terminal && html`<button class="btn primary" onClick=${() => setTerminal(true)}>Open sign-in terminal</button>`}
        </div>`}
        <${ApprovalCard} c=${c} reload=${reload} />
        ${server && html`<${ValuesCard} c=${c} reload=${reload} />`}
        ${server && html`<div class="card">
          ${c.data_folder && html`<h2 style="margin-bottom:6px">Data</h2>
          <p class="muted small">The container sees this folder at <code>/data</code>. It is the only thing that survives while the server sleeps.</p>
          <code class="mono small">${c.data_folder}</code>`}
          <div class="row-actions" style="justify-content:flex-start;margin-top:14px"><button class="btn danger small" onClick=${remove}>Remove connection</button></div>
        </div>`}
      </div>
      <div>
        ${terminal && html`<div class="card"><h2 style="margin-bottom:10px">Sign-in terminal</h2>
          <${SignInTerminal} connectionId=${c.id} onEnd=${() => { setTerminal(false); reload(); }} /></div>`}
        ${current ? html`<${ToolDetail} key=${current.id} c=${c} t=${current} reload=${reload} />`
          : html`<div class="card"><div class="empty">${c.error ? 'The tools are read once the server starts.' : 'This server reports no tools.'}</div></div>`}
      </div>
    </div>`;
}
