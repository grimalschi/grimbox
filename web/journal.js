// The journal: every call, with filters; a row opens its details (J-1 to J-4).
import { html, useState, useEffect, api, useLoad, PageHead, LoadError, Badge, when, duration, Loading } from './lib.js';

const OUTCOMES = [
  ['', 'All outcomes'], ['ok', 'Succeeded'], ['not ok', 'Not succeeded'], ['refused', 'Refused'], ['tool error', 'Tool error'],
  ['failed', 'Failed'], ['rejected', 'Rejected'], ['timed out', 'Timed out'], ['cancelled', 'Cancelled'], ['code error', 'Code error'],
  ['running', 'In progress'], ['approval', 'Needed approval'],
];

const OUTCOME_KIND = { ok: 'ok', running: 'info', refused: 'bad', rejected: 'bad', failed: 'bad', 'tool error': 'warn', 'code error': 'warn', 'timed out': 'warn', cancelled: '' };
const APPROVAL_KIND = { approved: 'ok', rejected: 'bad', 'timed out': 'warn', cancelled: '', waiting: 'info' };

function Outcome({ e }) {
  const label = e.outcome === 'ok' ? 'Succeeded' : e.outcome === 'running' ? (e.approval === 'waiting' ? 'Waiting' : 'In progress') : e.outcome[0].toUpperCase() + e.outcome.slice(1);
  return html`<${Badge} kind=${OUTCOME_KIND[e.outcome] ?? ''}>${label}<//>`;
}

function Approval({ e }) {
  if (!e.approval) return html`<span class="muted">—</span>`;
  return html`<${Badge} kind=${APPROVAL_KIND[e.approval] ?? ''}>${e.approval}<//>`;
}

function Detail({ id }) {
  const { data: d, error } = useLoad(() => api('GET', `/api/journal/${id}`), [id]);
  if (error) return html`<${LoadError} error=${error} />`;
  if (!d) return html`<${Loading} />`;
  return html`<div style="padding-top:12px">
    <dl class="kv">
      <dt>Time</dt><dd>${new Date(d.at).toLocaleString()}</dd>
      <dt>Endpoint · key</dt><dd><code>${d.endpoint}</code> · ${d.key_label}</dd>
      ${d.connection && html`<dt>Connection · tool</dt><dd>${d.connection} · <code>${d.tool}</code></dd>`}
      <dt>Outcome</dt><dd><${Outcome} e=${d} /> ${d.duration_ms !== null ? html`<span class="muted">in ${duration(d.duration_ms)}</span>` : ''}</dd>
      ${d.reason && html`<dt>Reason</dt><dd style="white-space:pre-wrap">${d.reason}</dd>`}
      ${d.approval && html`<dt>Approval</dt><dd><${Approval} e=${d} /></dd>`}
      ${d.approval_detail?.code_error && html`<dt>Approval code</dt><dd style="color:var(--red)">${d.approval_detail.code_error}</dd>`}
    </dl>
    ${d.code ? html`<div class="label" style="margin-top:12px">Code</div><pre class="code">${d.code}</pre>`
      : html`<div class="label" style="margin-top:12px">Arguments</div><pre class="code light">${JSON.stringify(d.arguments, null, 2)}</pre>`}
    ${d.children.length > 0 && html`<div class="label" style="margin-top:12px">Tool calls made by the code</div>
      <div class="table-wrap" style="margin:0"><table><thead><tr><th>Time</th><th>Tool</th><th>Arguments</th><th>Approval</th><th>Outcome</th><th>Duration</th></tr></thead>
      <tbody>${d.children.map((c) => html`<tr><td class="mono small">${when(c.at)}</td><td><code>${c.tool}</code><div class="line2">${c.connection}</div></td>
        <td class="args" title=${JSON.stringify(c.arguments)}>${JSON.stringify(c.arguments)}</td><td><${Approval} e=${c} /></td>
        <td><${Outcome} e=${c} />${c.reason && html`<div class="line2">${c.reason}</div>`}</td><td class="muted">${duration(c.duration_ms)}</td></tr>`)}</tbody></table></div>`}
  </div>`;
}

export function JournalPage() {
  const [q, setQ] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [outcome, setOutcome] = useState('');
  const [rows, setRows] = useState(null);
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState(null);
  const [error, setError] = useState('');
  const { data: endpoints } = useLoad(() => api('GET', '/api/endpoints'));
  const query = (before) => {
    const p = new URLSearchParams({ limit: '50' });
    if (q) p.set('q', q);
    if (endpoint) p.set('endpoint', endpoint);
    if (outcome) p.set('outcome', outcome);
    if (before) p.set('before', before);
    return api('GET', `/api/journal?${p}`);
  };
  const load = () => query().then((r) => { setRows(r); setMore(r.length === 50); setError(''); }).catch((e) => setError(e.message));
  useEffect(() => { const t = setTimeout(load, 200); return () => clearTimeout(t); }, [q, endpoint, outcome]);
  const loadMore = () => query(rows[rows.length - 1].id).then((r) => { setRows([...rows, ...r]); setMore(r.length === 50); });
  return html`
    <${PageHead} title="Journal" sub="Every call an agent made, refused ones included, with how approvals ended. Results are not stored."
      actions=${html`<button class="btn" onClick=${load}>Refresh</button>`} />
    <div class="row" style="margin-bottom:16px;max-width:900px">
      <input type="text" name="search" placeholder="Search tool, connection, key, arguments, code" value=${q} onInput=${(e) => setQ(e.target.value)} />
      <select class="fixed" style="width:180px" name="endpoint" value=${endpoint} onChange=${(e) => setEndpoint(e.target.value)}>
        <option value="">All endpoints</option>${(endpoints || []).map((e) => html`<option value=${e.name}>${e.name}</option>`)}
      </select>
      <select class="fixed" style="width:190px" name="outcome" value=${outcome} onChange=${(e) => setOutcome(e.target.value)}>
        ${OUTCOMES.map(([v, l]) => html`<option value=${v}>${l}</option>`)}
      </select>
    </div>
    ${error && html`<${LoadError} error=${error} />`}
    ${!rows ? html`<${Loading} />` : html`<div class="table-wrap">${rows.length ? html`<table>
      <thead><tr><th>Time</th><th>Endpoint</th><th>Key</th><th>Tool</th><th>Arguments</th><th>Approval</th><th>Outcome</th><th>Duration</th></tr></thead>
      <tbody>${rows.map((e) => html`
        <tr class="clickable ${open === e.id ? 'expanded' : ''}" onClick=${() => setOpen(open === e.id ? null : e.id)} data-testid="journal-row">
          <td class="mono small nowrap">${when(e.at)}</td>
          <td class="mono small">${e.endpoint}</td>
          <td class="nowrap">${e.key_label}</td>
          <td><code>${e.tool}</code><div class="line2">${e.code ? `${e.calls} tool call${e.calls === 1 ? '' : 's'}` : e.connection}</div></td>
          <td class="args">${e.code ? e.code.split('\n')[0] : JSON.stringify(e.arguments)}</td>
          <td><${Approval} e=${e} /></td>
          <td><${Outcome} e=${e} />${e.reason && e.outcome !== 'ok' && html`<div class="line2" style="max-width:280px">${e.reason.split('\n')[0].slice(0, 120)}</div>`}</td>
          <td class="muted nowrap">${duration(e.duration_ms)}</td>
        </tr>
        ${open === e.id && html`<tr><td class="detail-cell" colspan="8"><${Detail} id=${e.id} /></td></tr>`}`)}
      </tbody></table>` : html`<div class="empty">No entries${q || endpoint || outcome ? ' match the filter' : ' yet'}.</div>`}</div>
      ${more && html`<div style="text-align:center"><button class="btn" onClick=${loadMore}>Load older entries</button></div>`}`}`;
}
