// Functions: the list, and one form for adding and changing a function (section 15).
import {
  html, useState, useEffect, op, useLoad, useInterval, attempt, Badge, CopyButton, PageHead, Loading, LoadError, Field, FilesEditor,
  SecretInput, RunState, KindBadge, navigate, confirmAction,
} from './lib.js';

export function FunctionsPage() {
  const { data, error } = useLoad(() => op('function_list'));
  return html`
    <${PageHead} title="Functions" sub="A function is an HTTP service of your own that the hub runs in a container and publishes at an address. It sleeps until a request arrives and keeps its data in its own folder. A function can receive webhooks, run a bot, or decide approval requests."
      actions=${html`<a class="btn primary" href="#/functions/new">New function</a>`} />
    ${error && html`<${LoadError} error=${error} />`}
    ${!data ? html`<${Loading} />` : !data.length ? html`<div class="table-wrap"><div class="empty">
        <h3>No functions yet</h3><p>A function is any container that serves HTTP on the port given in <code>PORT</code>.</p>
        <a class="btn primary" href="#/functions/new">New function</a></div></div>`
      : html`<div class="table-wrap"><table>
        <thead><tr><th>Function</th><th>Kind</th><th>Address</th><th>State</th><th>Decides approvals for</th></tr></thead>
        <tbody>${data.map((f) => html`<tr>
          <td><a href="#/functions/${f.id}">${f.name}</a>${f.error && html`<div class="line2" style="color:var(--red)">${f.error.split('\n')[0].slice(0, 90)}</div>`}</td>
          <td><${KindBadge} kind=${f.kind} /><div class="line2 mono">${f.source}</div></td>
          <td><span class="address"><code class="mono">/fn/${f.name}/</code><${CopyButton} text=${f.url} /></span></td>
          <td><${RunState} state=${f.state} error=${f.error} /></td>
          <td>${f.approves_for.length ? f.approves_for.join(', ') : html`<span class="muted">none</span>`}</td>
        </tr>`)}</tbody></table></div>`}`;
}

const BLANK = {
  name: '', kind: 'files', image: '', env: [], idle_s: null, stop_s: null,
  files: [
    { path: 'Dockerfile', content: 'FROM node:24-alpine\nCOPY server.mjs /app/server.mjs\nCMD ["node", "/app/server.mjs"]\n' },
    { path: 'server.mjs', content: "import http from 'node:http';\n\nhttp.createServer((req, res) => {\n  res.end('Hello from a function.\\n');\n}).listen(process.env.PORT);\n" },
  ],
};

function EnvEditor({ env, setEnv, functionId }) {
  const set = (i, k, v) => setEnv(env.map((e, j) => (j === i ? { ...e, [k]: v } : e)));
  return html`<div data-testid="env-editor">
    ${env.length > 0 && html`<div class="table-wrap"><table>
      <thead><tr><th>Name</th><th>Value</th><th>Secret</th><th></th></tr></thead>
      <tbody>${env.map((e, i) => html`<tr>
        <td><input type="text" class="mono" name=${`env-name-${i}`} value=${e.name} placeholder="BOT_TOKEN" onInput=${(ev) => set(i, 'name', ev.target.value)} /></td>
        <td>${e.secret
          ? html`<${SecretInput} name=${`env-value-${i}`} value=${e.value} onInput=${(v) => set(i, 'value', v)}
              reveal=${functionId && (() => op('secret_show', { kind: 'function_value', id: functionId, name: e.name }))} />`
          : html`<input type="text" class="mono" name=${`env-value-${i}`} value=${e.value} onInput=${(ev) => set(i, 'value', ev.target.value)} />`}</td>
        <td><input type="checkbox" name=${`env-secret-${i}`} checked=${e.secret} onChange=${(ev) => set(i, 'secret', ev.target.checked)} /></td>
        <td><button type="button" class="btn ghost small" onClick=${() => setEnv(env.filter((_, j) => j !== i))}>Remove</button></td>
      </tr>`)}</tbody></table></div>`}
    <button type="button" class="btn small" onClick=${() => setEnv([...env, { name: '', value: '', secret: false }])}>Add variable</button>
  </div>`;
}

export function FunctionPage({ id }) {
  const isNew = id === 'new';
  const functionId = isNew ? null : Number(id);
  const { data, error, reload } = useLoad(() => (isNew ? Promise.resolve(BLANK) : op('function_get', { id: functionId })), [id]);
  const [f, setF] = useState(null);
  const [busy, setBusy] = useState(false);
  // The form is filled once; what the hub reports later (state, output) is read from `data`.
  useEffect(() => { if (data && !f) setF(structuredClone({ ...BLANK, ...data, files: data.files?.length ? data.files : BLANK.files })); }, [data]);
  useInterval(() => { if (!isNew && !busy) reload(); }, 4000);
  if (error) return html`<${LoadError} error=${error} />`;
  if (!f) return html`<${Loading} />`;
  const set = (k, v) => setF({ ...f, [k]: v });
  const definition = () => ({ name: f.name, kind: f.kind, image: f.image, files: f.files, env: f.env, idle_s: f.idle_s, stop_s: f.stop_s });
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    const r = await attempt(() => (isNew ? op('function_create', definition()) : op('function_update', { id: functionId, ...definition() })));
    setBusy(false);
    if (!r) return;
    if (isNew) navigate(`#/functions/${r.id}`);
    else reload();
  };
  const restart = async () => {
    setBusy(true);
    await attempt(() => op('function_restart', { id: functionId }));
    setBusy(false);
    reload();
  };
  const remove = async () => {
    if (!confirmAction(`Remove the function ${data.name}? Its container is stopped and its data folder is deleted.`)) return;
    if (await attempt(() => op('function_remove', { id: functionId }), 'Function removed')) navigate('#/functions');
  };
  return html`
    <${PageHead} crumbs=${[{ label: 'Functions', href: '#/functions' }, { label: isNew ? 'New' : data.name }]} title=${isNew ? 'New function' : data.name}
      badge=${!isNew && html`<${RunState} state=${data.state} error=${data.error} />`}
      actions=${!isNew && html`<button class="btn" onClick=${restart} disabled=${busy}>${busy ? html`<span class="spinner"></span> Starting…` : 'Restart'}</button>`} />
    ${!isNew && html`<div class="address" style="margin:-8px 0 22px"><code class="mono" data-testid="function-url">${data.url}</code><${CopyButton} text=${data.url} label="Copy" /></div>`}
    ${!isNew && data.error && html`<div class="alert bad" data-testid="function-error"><b>The function could not be built or started.</b> Correct it and save again.<pre>${data.error}</pre></div>`}
    ${!isNew && data.approves_for.length > 0 && html`<div class="alert info">This function receives the approval requests of ${data.approves_for.join(', ')}.</div>`}
    <form onSubmit=${save}>
      <div class="card">
        <div class="grid2">
          <${Field} label="Name" hint=${html`Lowercase letters, digits, _ and -. The function is reached at <code>/fn/${f.name || 'name'}/</code>; it receives the path without that part.`}>
            <input type="text" class="mono" name="function-name" required value=${f.name} onInput=${(e) => set('name', e.target.value.trim())} placeholder="telegram" /><//>
          <${Field} label="Kind">
            <div class="segmented">${[['files', 'Files'], ['image', 'Image']].map(([k, label]) => html`
              <button type="button" class=${f.kind === k ? 'on' : ''} onClick=${() => set('kind', k)}>${label}</button>`)}</div>
          <//>
        </div>
        ${f.kind === 'image' && html`<${Field} label="Image" hint="Any image that serves HTTP on the port given in PORT, for example one made for Cloud Run or with a Functions Framework. The hub pulls it if it is missing.">
          <input type="text" class="mono" name="image" value=${f.image} onInput=${(e) => set('image', e.target.value)} placeholder="registry.example.com/my-function" /><//>`}
      </div>
      ${f.kind === 'files' && html`<div class="card"><div class="card-head"><div><h2>Files</h2><div class="sub">One of them must be <code>Dockerfile</code>. The hub builds the image itself. The container has to serve HTTP on the port given in the environment variable <code>PORT</code>, and has its own folder at <code>/data</code>.</div></div></div>
        <${FilesEditor} files=${f.files} setFiles=${(v) => set('files', v)} /></div>`}

      <div class="card">
        <div class="card-head"><div><h2>Environment variables</h2><div class="sub">What the function needs to know, such as the token of a bot. Secrets are never shown to agents. The hub adds <code>PORT</code>.</div></div></div>
        <${EnvEditor} env=${f.env} setEnv=${(v) => set('env', v)} functionId=${functionId} />
      </div>

      <div class="card">
        <h2 style="margin-bottom:14px">Lifetime</h2>
        <div class="grid2">
          <${Field} label="Idle time, seconds" hint="How long the function keeps running after its last request. Empty: the default from Settings.">
            <input type="number" min="1" name="idle" value=${f.idle_s ?? ''} placeholder="default" onInput=${(e) => set('idle_s', e.target.value === '' ? null : Number(e.target.value))} /><//>
          <${Field} label="Stop time, seconds" hint="How long the function is given to save its state when it is stopped, before it is killed. Empty: the default.">
            <input type="number" min="0" name="stop" value=${f.stop_s ?? ''} placeholder="default" onInput=${(e) => set('stop_s', e.target.value === '' ? null : Number(e.target.value))} /><//>
        </div>
      </div>

      <div class="row-actions" style="margin-bottom:24px">
        ${!isNew && html`<button type="button" class="btn danger" style="margin-right:auto" onClick=${remove}>Remove function</button>`}
        ${busy && html`<span class="muted small"><span class="spinner"></span> Building and starting the function…</span>`}
        <a class="btn" href="#/functions">Cancel</a>
        <button class="btn primary" type="submit" disabled=${busy}>${isNew ? 'Create function' : 'Save function'}</button>
      </div>
    </form>
    ${!isNew && html`<div class="card">
      <div class="card-head"><div><h2>Output</h2><div class="sub">The last lines the container printed.</div></div></div>
      ${data.output ? html`<pre class="code" data-testid="function-output">${data.output}</pre>` : html`<p class="muted">Nothing printed yet.</p>`}
    </div>`}`;
}
