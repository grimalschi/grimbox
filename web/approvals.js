// Approvals: every request, the waiting ones with a way to decide them, the ended ones with how they ended (AP-8).
import { html, op, useLoad, useInterval, attempt, copy, PageHead, Loading, LoadError, ago, when, Badge } from './lib.js';

const ENDED_KIND = { approved: 'ok', rejected: 'bad', 'timed out': 'warn', cancelled: '' };

// Who was told about the request besides this page.
function Asked({ a }) {
  return a.function ? html`sent to the function <code>${a.function}</code>` : 'waits for a person';
}

export function ApprovalsPage({ refreshSummary }) {
  const { data, error, reload } = useLoad(() => op('approval_list'));
  useInterval(reload, 3000);
  const decide = async (a, decision, done) => {
    if (await attempt(() => op('approval_decide', { id: a.id, decision }), done)) { reload(); refreshSummary(); }
  };
  // An address decides the request, so the hub hands it out like a secret: only when asked.
  const copyAddress = async (a, name) => {
    const r = await attempt(() => op('secret_show', { kind: 'approval_address', id: a.id, name }));
    if (r) copy(r.value);
  };
  return html`
    <${PageHead} title="Approvals" sub="Calls of tools that require approval. A request waits here until someone decides it, with the buttons or through one of its two addresses: whoever has an address can decide. If the connection names an approval function, the function is told about the request as well." />
    ${error && html`<${LoadError} error=${error} />`}
    ${!data ? html`<${Loading} />` : html`
      ${!data.waiting.length && html`<div class="table-wrap"><div class="empty"><h3>Nothing is waiting</h3>
        <p>A call to a tool that requires approval appears here until it is approved, rejected, times out or its agent stops waiting.</p></div></div>`}
      ${data.waiting.map((a) => html`<div class="card" data-testid="approval">
        <div class="card-head">
          <div><div class="title-row"><span class="tool-title" style="font-size:16px">${a.request.tool}</span><${Badge} kind="warn">waiting<//></div>
            <div class="sub">of ${a.request.connection} · endpoint <code>${a.request.endpoint}</code> · key ${a.request.key} · ${ago(a.created_at)} · <${Asked} a=${a} /></div></div>
          <div class="actions">
            <button class="btn danger" onClick=${() => decide(a, 'reject', 'Rejected')}>Reject</button>
            <button class="btn primary" onClick=${() => decide(a, 'approve', 'Approved')}>Approve</button>
          </div>
        </div>
        <div class="label">Arguments</div>
        <pre class="code light">${JSON.stringify(a.request.arguments, null, 2)}</pre>
        <div class="actions" style="margin-top:14px">
          <span class="muted small">To let someone else decide, give them an address:</span>
          <button class="btn small" onClick=${() => copyAddress(a, 'approve')}>Copy approve address</button>
          <button class="btn small" onClick=${() => copyAddress(a, 'reject')}>Copy reject address</button>
        </div>
        ${a.function_error && html`<div class="alert bad" style="margin:14px 0 0">The approval function failed, so the request waits for a person: <pre>${a.function_error}</pre></div>`}
      </div>`)}
      ${data.ended.length > 0 && html`<div class="section-title"><div><h2>Ended</h2><div class="sub">The last requests that were decided, timed out or were cancelled.</div></div></div>
        <div class="table-wrap" data-testid="approvals-ended"><table>
        <thead><tr><th>Ended</th><th>Tool</th><th>Endpoint</th><th>Key</th><th>Arguments</th><th>Asked</th><th>How it ended</th></tr></thead>
        <tbody>${data.ended.map((a) => html`<tr>
          <td class="mono small nowrap">${when(a.ended_at)}</td>
          <td><code>${a.request.tool}</code><div class="line2">${a.request.connection}</div></td>
          <td class="mono small">${a.request.endpoint}</td>
          <td class="nowrap">${a.request.key}</td>
          <td class="args" title=${JSON.stringify(a.request.arguments)}>${JSON.stringify(a.request.arguments)}</td>
          <td class="small">${a.function ? html`<code>${a.function}</code>` : html`<span class="muted">a person</span>`}</td>
          <td><${Badge} kind=${ENDED_KIND[a.status] ?? ''}>${a.status}<//></td>
        </tr>`)}</tbody></table></div>`}`}`;
}
