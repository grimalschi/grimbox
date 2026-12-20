// Servers: the list, and one form for adding and changing a server of any kind.
import {
  html, useState, useEffect, api, useLoad, attempt, Badge, PageHead, Loading, LoadError, Field, CodeArea, ListArea,
  navigate, confirmAction, KindBadge, toast,
} from './lib.js';

export function ServersPage() {
  const { data, error } = useLoad(() => api('GET', '/api/servers'));
  return html`
    <${PageHead} title="Servers" sub="A server is a way to reach an MCP server: a container image, a set of files the hub builds into an image, or the address of a remote server. It holds nothing of one account; that belongs to connections."
      actions=${html`<a class="btn primary" href="#/servers/new">New server</a>`} />
    ${error && html`<${LoadError} error=${error} />`}
    ${!data ? html`<${Loading} />` : !data.length ? html`<div class="table-wrap"><div class="empty">
        <h3>No servers yet</h3><p>Add an image such as <code>mcp/time</code>, files with a Dockerfile, or a remote address.</p>
        <a class="btn primary" href="#/servers/new">New server</a></div></div>`
      : html`<div class="table-wrap"><table>
        <thead><tr><th>Server</th><th>Kind</th><th>Source</th><th>Fields</th><th>Sign-in</th><th>Connections</th></tr></thead>
        <tbody>${data.map((s) => html`<tr>
          <td><a href="#/servers/${s.id}">${s.name}</a></td>
          <td><${KindBadge} kind=${s.kind} /></td>
          <td class="mono small">${s.source}</td>
          <td>${s.fields.length ? s.fields.map((f) => html`<div class="small"><code>${f.name}</code>${f.secret ? html` <${Badge} kind="warn">secret<//>` : ''}</div>`) : html`<span class="muted">none</span>`}</td>
          <td>${s.signin.length ? 'yes' : html`<span class="muted">no</span>`}</td>
          <td>${s.connections.length ? s.connections.map((c, i) => html`${i ? ', ' : ''}<a href="#/connections/${c.id}">${c.name}</a>`) : html`<span class="muted">none</span>`}</td>
        </tr>`)}</tbody></table></div>`}`;
}

const BLANK = {
  name: '', kind: 'image', image: '', files: [{ path: 'Dockerfile', content: 'FROM node:24-alpine\n' }], url: '', headers: [],
  entrypoint: [], command: [], env: [], fields: [], signin: [], idle_s: null, stop_s: null,
};

function NameValueRows({ rows, setRows, nameLabel, valuePlaceholder, testid }) {
  const set = (i, k, v) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return html`<div class="list-rows" data-testid=${testid}>
    ${rows.map((r, i) => html`<div class="row">
      <input type="text" class="mono" placeholder=${nameLabel} value=${r.name} onInput=${(e) => set(i, 'name', e.target.value)} />
      <input type="text" class="mono" placeholder=${valuePlaceholder} value=${r.value} onInput=${(e) => set(i, 'value', e.target.value)} />
      <button type="button" class="btn ghost small fixed" onClick=${() => setRows(rows.filter((_, j) => j !== i))}>Remove</button>
    </div>`)}
    <button type="button" class="btn small" onClick=${() => setRows([...rows, { name: '', value: '' }])}>Add</button>
  </div>`;
}

function FieldsEditor({ fields, setFields }) {
  const set = (i, k, v) => setFields(fields.map((f, j) => (j === i ? { ...f, [k]: v } : f)));
  return html`<div data-testid="fields-editor">
    ${fields.length > 0 && html`<div class="table-wrap"><table>
      <thead><tr><th>Name</th><th>Description</th><th>Secret</th><th>Required</th><th>Default</th><th></th></tr></thead>
      <tbody>${fields.map((f, i) => html`<tr>
        <td><input type="text" class="mono" name=${`field-name-${i}`} value=${f.name} placeholder="API_KEY" onInput=${(e) => set(i, 'name', e.target.value)} /></td>
        <td><input type="text" value=${f.description} onInput=${(e) => set(i, 'description', e.target.value)} /></td>
        <td><input type="checkbox" name=${`field-secret-${i}`} checked=${f.secret} onChange=${(e) => set(i, 'secret', e.target.checked)} /></td>
        <td><input type="checkbox" checked=${f.required} onChange=${(e) => set(i, 'required', e.target.checked)} /></td>
        <td><input type="text" class="mono" value=${f.default ?? ''} onInput=${(e) => set(i, 'default', e.target.value)} /></td>
        <td><button type="button" class="btn ghost small" onClick=${() => setFields(fields.filter((_, j) => j !== i))}>Remove</button></td>
      </tr>`)}</tbody></table></div>`}
    <button type="button" class="btn small" onClick=${() => setFields([...fields, { name: '', description: '', secret: false, required: false, default: '' }])}>Add field</button>
  </div>`;
}

function FilesEditor({ files, setFiles }) {
  const [current, setCurrent] = useState(0);
  const [manager, setManager] = useState('npm');
  const [pkg, setPkg] = useState('');
  const i = Math.min(current, files.length - 1);
  const f = files[i];
  const set = (k, v) => setFiles(files.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const add = () => { setFiles([...files, { path: `file${files.length}.txt`, content: '' }]); setCurrent(files.length); };
  const generate = async () => {
    const r = await attempt(() => api('POST', '/api/servers/package', { manager, package: pkg }));
    if (!r) return;
    const others = files.filter((x) => x.path !== 'Dockerfile');
    if (files.some((x) => x.path === 'Dockerfile' && x.content.trim() && x.content !== BLANK.files[0].content) && !confirmAction('Replace the current Dockerfile?')) return;
    setFiles([...r.files, ...others]);
    setCurrent(0);
    toast('Dockerfile generated. Use it as it is or edit it.');
  };
  return html`<div>
    <div class="alert info" style="margin-bottom:14px">
      <div class="label">Generate from a package</div>
      <div class="row">
        <select class="fixed" style="width:110px" value=${manager} onChange=${(e) => setManager(e.target.value)}><option value="npm">npm</option><option value="pypi">PyPI</option></select>
        <input type="text" class="mono" placeholder=${manager === 'npm' ? '@modelcontextprotocol/server-everything' : 'mcp-server-fetch'} value=${pkg} onInput=${(e) => setPkg(e.target.value.trim())} />
        <button type="button" class="btn fixed" onClick=${generate} disabled=${!pkg}>Generate Dockerfile</button>
      </div>
      <div class="hint">For servers published as a package and started with npx or uvx. The hub writes a Dockerfile that installs and starts it.</div>
    </div>
    <div class="files">
      <div>
        ${files.map((x, j) => html`<div class="file-tab ${j === i ? 'on' : ''}" onClick=${() => setCurrent(j)}><span>${x.path || '(no name)'}</span></div>`)}
        <button type="button" class="btn small" style="margin-top:8px" onClick=${add}>Add file</button>
      </div>
      ${f && html`<div>
        <div class="row" style="margin-bottom:8px">
          <input type="text" class="mono" name="file-path" value=${f.path} onInput=${(e) => set('path', e.target.value)} />
          ${files.length > 1 && html`<button type="button" class="btn ghost small fixed" onClick=${() => { setFiles(files.filter((_, j) => j !== i)); setCurrent(0); }}>Remove file</button>`}
        </div>
        <${CodeArea} key=${i} name="file-content" value=${f.content} onInput=${(v) => set('content', v)} rows="16" />
      </div>`}
    </div>
  </div>`;
}

export function ServerPage({ id }) {
  const isNew = id === 'new';
  const { data, error } = useLoad(() => (isNew ? Promise.resolve(BLANK) : api('GET', `/api/servers/${id}`)), [id]);
  const [s, setS] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (data) setS(structuredClone({ ...BLANK, ...data, files: data.files?.length ? data.files : BLANK.files })); }, [data]);
  if (error) return html`<${LoadError} error=${error} />`;
  if (!s) return html`<${Loading} />`;
  const set = (k, v) => setS({ ...s, [k]: v });
  const container = s.kind !== 'remote';
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    const r = await attempt(() => (isNew ? api('POST', '/api/servers', s) : api('PUT', `/api/servers/${id}`, s)), isNew ? 'Server added' : 'Server saved. Its connections use the change at their next start.');
    setBusy(false);
    if (r && isNew) navigate(`#/servers/${r.id}`);
  };
  const remove = async () => {
    if (!confirmAction(`Remove the server ${s.name}?`)) return;
    if (await attempt(() => api('DELETE', `/api/servers/${id}`), 'Server removed')) navigate('#/servers');
  };
  return html`
    <${PageHead} crumbs=${[{ label: 'Servers', href: '#/servers' }, { label: isNew ? 'New' : data.name }]} title=${isNew ? 'New server' : data.name}
      badge=${!isNew && html`<${KindBadge} kind=${data.kind} />`}
      actions=${!isNew && html`<a class="btn" href="#/connections/new?server=${id}">New connection</a>`} />
    <form onSubmit=${save}>
      <div class="card">
        <div class="grid2">
          <${Field} label="Name"><input type="text" name="server-name" required value=${s.name} onInput=${(e) => set('name', e.target.value)} placeholder="Time" /><//>
          <${Field} label="Kind">
            <div class="segmented">${[['image', 'Image'], ['files', 'Files'], ['remote', 'Remote']].map(([k, label]) => html`
              <button type="button" class=${s.kind === k ? 'on' : ''} onClick=${() => set('kind', k)}>${label}</button>`)}</div>
          <//>
        </div>
        ${s.kind === 'image' && html`<${Field} label="Image" hint="Any image that runs an MCP server on standard input and output, as docker run -i starts it; for example any image of the Docker MCP Catalog. The hub pulls it if it is missing.">
          <input type="text" class="mono" name="image" value=${s.image} onInput=${(e) => set('image', e.target.value)} placeholder="mcp/time" /><//>`}
        ${s.kind === 'remote' && html`
          <${Field} label="Address" hint="An MCP server reachable over Streamable HTTP. If it requires OAuth, connections sign in on their page.">
            <input type="text" class="mono" name="url" value=${s.url} onInput=${(e) => set('url', e.target.value)} placeholder="https://mcp.example.com/mcp" /><//>
          <div class="label">Request headers</div>
          <${NameValueRows} testid="headers" rows=${s.headers} setRows=${(v) => set('headers', v)} nameLabel="Header" valuePlaceholder="Bearer \${API_KEY}" />`}
      </div>
      ${s.kind === 'files' && html`<div class="card"><div class="card-head"><div><h2>Files</h2><div class="sub">One of them must be <code>Dockerfile</code>. The hub builds the image itself (no BuildKit needed) when a connection first starts.</div></div></div>
        <${FilesEditor} files=${s.files} setFiles=${(v) => set('files', v)} /></div>`}

      <div class="card">
        <div class="card-head"><div><h2>Fields</h2><div class="sub">The values each connection supplies. <code>\${name}</code> in an environment variable, a command item or a request header is replaced by the value.${container ? ' A field that no placeholder names becomes an environment variable of the same name.' : ''}</div></div></div>
        <${FieldsEditor} fields=${s.fields} setFields=${(v) => set('fields', v)} />
      </div>

      ${container && html`<div class="card">
        <h2 style="margin-bottom:14px">Container</h2>
        <div class="grid2">
          <${Field} label="Entry point" hint="One item per line. Empty: the image's own."><${ListArea} name="entrypoint" value=${s.entrypoint} onInput=${(v) => set('entrypoint', v)} /><//>
          <${Field} label="Command" hint="One item per line. Empty: the image's own."><${ListArea} name="command" value=${s.command} onInput=${(v) => set('command', v)} /><//>
        </div>
        <div class="label">Environment variables</div>
        <${NameValueRows} testid="env" rows=${s.env} setRows=${(v) => set('env', v)} nameLabel="NAME" valuePlaceholder="value or \${field}" />
        <div class="grid2" style="margin-top:16px">
          <${Field} label="Sign-in command" hint="One item per line; it replaces the entry point. A person runs it once in a terminal on the connection's page, for example to scan a QR code or type a code. Empty: no sign-in.">
            <${ListArea} name="signin" value=${s.signin} onInput=${(v) => set('signin', v)} placeholder=${'node\n/app/signin.mjs'} /><//>
          <div></div>
        </div>
      </div>`}

      <div class="card">
        <h2 style="margin-bottom:14px">Lifetime</h2>
        <div class="grid2">
          <${Field} label="Idle time, seconds" hint=${container ? 'How long the server keeps running after its last call. Empty: the default from Settings.' : 'How long the session with the remote server stays open after its last call. Empty: the default from Settings.'}>
            <input type="number" min="1" name="idle" value=${s.idle_s ?? ''} placeholder="default" onInput=${(e) => set('idle_s', e.target.value === '' ? null : Number(e.target.value))} /><//>
          ${container && html`<${Field} label="Stop time, seconds" hint="How long the server is given to save its state when it is stopped, before it is killed. Empty: the default.">
            <input type="number" min="0" name="stop" value=${s.stop_s ?? ''} placeholder="default" onInput=${(e) => set('stop_s', e.target.value === '' ? null : Number(e.target.value))} /><//>`}
        </div>
      </div>

      <div class="row-actions" style="margin-bottom:24px">
        ${!isNew && html`<button type="button" class="btn danger" style="margin-right:auto" onClick=${remove} disabled=${(data.connections || []).length > 0}
          title=${(data.connections || []).length ? 'Remove its connections first' : ''}>Remove server</button>`}
        <a class="btn" href="#/servers">Cancel</a>
        <button class="btn primary" type="submit" disabled=${busy}>${isNew ? 'Add server' : 'Save server'}</button>
      </div>
      ${!isNew && (data.connections || []).length > 0 && html`<p class="muted small" style="text-align:right">Used by ${(data.connections || []).map((c, i) => html`${i ? ', ' : ''}<a href="#/connections/${c.id}">${c.name}</a>`)}; it cannot be removed while they exist.</p>`}
    </form>`;
}
