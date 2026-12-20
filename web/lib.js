// Shared pieces of the web interface: API access, small components, formatting.
import { h, render } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import htm from 'htm';

export const html = htm.bind(h);
export { useState, useEffect, useCallback, useRef, render };

// ---------- operations ----------

export const events = new EventTarget();

async function post(path, body) {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/login') events.dispatchEvent(new Event('signed-out'));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// Calls one operation of the hub by its name. Everything the interface does is an operation.
export const op = (name, input) => post(`/api/${name}`, input);

export const session = {
  state: () => fetch('/api/session').then((r) => r.json()),
  open: (password) => post('/api/login', { password }),
  close: () => post('/api/logout'),
};

// What the hub returns in place of a secret value or a key.
export const MASK = '********';

export function useLoad(fn, deps = []) {
  const [state, setState] = useState({ data: undefined, error: undefined, loading: true });
  const reload = useCallback(async () => {
    try {
      const data = await fn();
      setState({ data, error: undefined, loading: false });
    } catch (e) {
      setState((s) => ({ ...s, error: e.message, loading: false }));
    }
  }, deps);
  useEffect(() => { reload(); }, [reload]);
  return { ...state, reload };
}

export function useInterval(fn, ms) {
  const saved = useRef(fn);
  saved.current = fn;
  useEffect(() => {
    const t = setInterval(() => saved.current(), ms);
    return () => clearInterval(t);
  }, [ms]);
}

// ---------- toasts and dialogs ----------

export function toast(message, kind = '') {
  events.dispatchEvent(new CustomEvent('toast', { detail: { message, kind } }));
}

export function Toasts() {
  const [list, setList] = useState([]);
  useEffect(() => {
    const on = (e) => {
      const id = Math.random();
      setList((l) => [...l, { id, ...e.detail }]);
      setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), 4500);
    };
    events.addEventListener('toast', on);
    return () => events.removeEventListener('toast', on);
  }, []);
  return html`<div class="toasts">${list.map((t) => html`<div class="toast ${t.kind}" key=${t.id}>${t.message}</div>`)}</div>`;
}

// Runs an action, reports failure as a toast, and returns whether it succeeded.
export async function attempt(fn, success) {
  try {
    const r = await fn();
    if (success) toast(success);
    return r ?? true;
  } catch (e) {
    toast(e.message, 'bad');
    return false;
  }
}

export function Modal({ title, onClose, children }) {
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return html`<div class="modal-back" onMouseDown=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div class="modal" role="dialog" aria-label=${title}><h2>${title}</h2>${children}</div>
  </div>`;
}

export function confirmAction(message) {
  return window.confirm(message);
}

// ---------- small components ----------

const COPY_ICON = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="5" y="5" width="8.5" height="8.5" rx="1.5"/><path d="M10.5 5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5H5"/></svg>`;

export async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const t = document.createElement('textarea');
    t.value = text;
    document.body.appendChild(t);
    t.select();
    document.execCommand('copy');
    t.remove();
  }
  toast('Copied');
}

export function CopyButton({ text, label }) {
  if (label) return html`<button class="btn small" type="button" onClick=${() => copy(text)}>${label}</button>`;
  return html`<button class="icon-btn" type="button" title="Copy" aria-label="Copy" onClick=${(e) => { e.stopPropagation(); copy(text); }}>${COPY_ICON}</button>`;
}

export function Badge({ kind = '', children, title }) {
  return html`<span class="badge ${kind}" title=${title}>${children}</span>`;
}

export function PageHead({ crumbs, title, sub, badge, actions }) {
  return html`<div class="page-head">
    <div>
      ${crumbs && html`<div class="crumbs">${crumbs.map((c, i) => html`${i ? ' / ' : ''}${c.href ? html`<a href=${c.href}>${c.label}</a>` : c.label}`)}</div>`}
      <div class="title-row"><h1>${title}</h1>${badge}</div>
      ${sub && html`<div class="sub">${sub}</div>`}
    </div>
    ${actions && html`<div class="actions">${actions}</div>`}
  </div>`;
}

export function Loading() {
  return html`<div class="empty"><span class="spinner"></span></div>`;
}

export function LoadError({ error }) {
  return html`<div class="alert bad">${error}</div>`;
}

export function Field({ label, hint, children }) {
  return html`<label class="field"><span>${label}</span>${children}${hint && html`<div class="hint">${hint}</div>`}</label>`;
}

// An input for a secret. A stored secret arrives masked; `reveal` fetches it when the admin asks to see it.
export function SecretInput({ value, onInput, placeholder, name, reveal }) {
  const [shown, setShown] = useState(false);
  const toggle = async () => {
    if (!shown && value === MASK && reveal) {
      const real = await attempt(reveal);
      if (real === false) return;
      onInput(real.value);
    }
    setShown(!shown);
  };
  return html`<div class="secret-input">
    <input type=${shown ? 'text' : 'password'} class="mono" name=${name} value=${value} placeholder=${placeholder} autocomplete="off"
      onInput=${(e) => onInput(e.target.value)} />
    <button type="button" class="btn ghost small" onClick=${toggle}>${shown ? 'Hide' : 'Show'}</button>
  </div>`;
}

// The files of a files server or of a function: a list of paths, and the content of the chosen one.
export function FilesEditor({ files, setFiles }) {
  const [current, setCurrent] = useState(0);
  const i = Math.min(current, files.length - 1);
  const f = files[i];
  const set = (k, v) => setFiles(files.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const add = () => { setFiles([...files, { path: `file${files.length}.txt`, content: '' }]); setCurrent(files.length); };
  return html`<div class="files">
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
  </div>`;
}

// A textarea for code: Tab inserts four spaces.
export function CodeArea({ value, onInput, rows = 8, placeholder, name }) {
  const onKeyDown = (e) => {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const t = e.target;
    const s = t.selectionStart;
    t.value = t.value.slice(0, s) + '    ' + t.value.slice(t.selectionEnd);
    t.selectionStart = t.selectionEnd = s + 4;
    onInput(t.value);
  };
  return html`<textarea class="code" rows=${rows} name=${name} spellcheck="false" placeholder=${placeholder} value=${value}
    onInput=${(e) => onInput(e.target.value)} onKeyDown=${onKeyDown}></textarea>`;
}

// One item per line, for commands and entry points.
export function ListArea({ value, onInput, placeholder, name }) {
  const [text, setText] = useState((value || []).join('\n'));
  return html`<textarea class="code" style="min-height:70px" rows="3" name=${name} spellcheck="false" placeholder=${placeholder} value=${text}
    onInput=${(e) => { setText(e.target.value); onInput(e.target.value.split('\n').map((x) => x.trim()).filter(Boolean)); }}></textarea>`;
}

// ---------- formatting ----------

export function ago(ms) {
  if (!ms) return 'never';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 10) return 'just now';
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

export function when(ms) {
  const d = new Date(ms);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  if (d.toDateString() === new Date().toDateString()) return time;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
}

export function duration(ms) {
  if (ms === null || ms === undefined) return '';
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.round(ms / 60_000)} min`;
}

export function plural(n, word, many = `${word}s`) {
  return `${n} ${n === 1 ? word : many}`;
}

export function periodText(s) {
  for (const [n, name] of [[86400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second']]) {
    if (s % n === 0) return s / n === 1 ? name : `${s / n} ${name}s`;
  }
  return `${s} seconds`;
}

const STATE_BADGE = {
  asleep: ['', 'Asleep'],
  starting: ['info', 'Starting'],
  running: ['ok', 'Running'],
  stopping: ['', 'Stopping'],
  'signing in': ['info', 'Signing in'],
};

// The state of the container of a connection or of a function.
export function RunState({ state, error, signinNeeded }) {
  if (signinNeeded) return html`<${Badge} kind="warn">Sign-in needed<//>`;
  if (error) return html`<${Badge} kind="bad">Failed<//>`;
  const [kind, label] = STATE_BADGE[state] || ['', state];
  return html`<${Badge} kind=${kind}>${label}<//>`;
}

export function KindBadge({ kind }) {
  const label = { image: 'Image', files: 'Files', remote: 'Remote', hub: 'The hub itself' }[kind] || kind;
  return html`<${Badge} kind=${kind === 'remote' ? 'warn' : kind === 'files' ? 'info' : ''}>${label}<//>`;
}

export function navigate(hash) {
  window.location.hash = hash;
}
