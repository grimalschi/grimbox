// Approvals: the requests that are waiting, each with its two addresses (AP-8).
import { html, api, useLoad, useInterval, attempt, PageHead, Loading, LoadError, CopyButton, ago, Badge } from './lib.js';

async function decide(url, label) {
  return attempt(async () => {
    const res = await fetch(url, { method: 'POST' });
    const r = await res.json();
    if (!res.ok) throw new Error(r.error);
    return r;
  }, label);
}

export function ApprovalsPage({ refreshSummary }) {
  const { data, error, reload } = useLoad(() => api('GET', '/api/approvals'));
  useInterval(reload, 3000);
  const act = async (url, label) => { if (await decide(url, label)) { reload(); refreshSummary(); } };
  return html`
    <${PageHead} title="Approvals" sub="Calls that wait for a decision. Each request has two addresses: whoever has one decides. The approval code in Settings receives both when the request is created; a browser that opens an address shows the request and a button." />
    ${error && html`<${LoadError} error=${error} />`}
    ${!data ? html`<${Loading} />` : !data.length ? html`<div class="table-wrap"><div class="empty"><h3>Nothing is waiting</h3>
        <p>A call to a tool that requires approval appears here until it is approved, rejected, times out or its agent stops waiting. The journal shows how each request ended.</p></div></div>`
      : data.map((a) => html`<div class="card" data-testid="approval">
        <div class="card-head">
          <div><div class="title-row"><span class="tool-title" style="font-size:16px">${a.request.tool}</span><${Badge} kind="warn">waiting<//></div>
            <div class="sub">of <a href="#/connections">${a.request.connection}</a> · endpoint <code>${a.request.endpoint}</code> · key ${a.request.key} · ${ago(a.created_at)}</div></div>
          <div class="actions">
            <button class="btn danger" onClick=${() => act(a.reject_url, 'Rejected')}>Reject</button>
            <button class="btn primary" onClick=${() => act(a.approve_url, 'Approved')}>Approve</button>
          </div>
        </div>
        <div class="label">Arguments</div>
        <pre class="code light">${JSON.stringify(a.request.arguments, null, 2)}</pre>
        <dl class="kv" style="margin-top:14px">
          <dt>Approve address</dt><dd><span class="address"><code class="mono small">${a.approve_url}</code><${CopyButton} text=${a.approve_url} /></span></dd>
          <dt>Reject address</dt><dd><span class="address"><code class="mono small">${a.reject_url}</code><${CopyButton} text=${a.reject_url} /></span></dd>
        </dl>
        ${a.code_error && html`<div class="alert bad" style="margin:14px 0 0">The approval code failed: <pre>${a.code_error}</pre></div>`}
      </div>`)}`;
}
