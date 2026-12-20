// Settings: exactly the five of AD-5.
import { html, useState, useEffect, api, useLoad, attempt, PageHead, Loading, LoadError, Field, CodeArea } from './lib.js';

const EXAMPLE = `# Runs when an approval request is created. Python, in Monty: 30 s, 64 MB.
# request: id, endpoint, key, connection, tool, arguments, approve_url, reject_url
# Return "approve" or "reject" to decide now; anything else waits for an address.

text = "Approve " + request["tool"] + " for " + request["key"] + "?\\n" + approve_url
r = await http_request(
    "https://api.telegram.org/bot<TOKEN>/sendMessage",
    method="POST",
    body={"chat_id": 123456, "text": text},
)
None
`;

export function SettingsPage() {
  const { data, error } = useLoad(() => api('GET', '/api/settings'));
  const [s, setS] = useState(null);
  useEffect(() => { if (data) setS({ ...data, wait_min: data.approval_wait_s / 60 }); }, [data]);
  if (error) return html`<${LoadError} error=${error} />`;
  if (!s) return html`<${Loading} />`;
  const set = (k, v) => setS({ ...s, [k]: v });
  const save = (fields, msg) => async (e) => {
    e.preventDefault();
    const body = {};
    for (const f of fields) body[f] = f === 'approval_wait_s' ? Math.round(Number(s.wait_min) * 60) : s[f];
    await attempt(() => api('PUT', '/api/settings', body), msg);
  };
  return html`
    <${PageHead} title="Settings" sub="Settings of the whole hub." />
    <div class="grid-settings">
      <div>
        <form class="card" onSubmit=${save(['approval_wait_s'], 'Waiting time saved')}>
          <h2 style="margin-bottom:14px">Approvals</h2>
          <${Field} label="A request waits, in minutes" hint="After this the call fails and the agent receives an error.">
            <input type="number" min="0.1" step="any" name="approval-wait" value=${s.wait_min} onInput=${(e) => set('wait_min', e.target.value)} /><//>
          <div class="row-actions"><button class="btn primary" type="submit">Save</button></div>
        </form>
        <form class="card" onSubmit=${save(['idle_s', 'stop_s'], 'Server defaults saved')}>
          <h2 style="margin-bottom:14px">Servers</h2>
          <div class="grid2">
            <${Field} label="Idle time, seconds" hint="A server sleeps after this long without calls, unless it sets its own.">
              <input type="number" min="1" name="idle" value=${s.idle_s} onInput=${(e) => set('idle_s', Number(e.target.value))} /><//>
            <${Field} label="Stop time, seconds" hint="Time to save state when stopped, before a kill.">
              <input type="number" min="0" name="stop" value=${s.stop_s} onInput=${(e) => set('stop_s', Number(e.target.value))} /><//>
          </div>
          <div class="row-actions"><button class="btn primary" type="submit">Save</button></div>
        </form>
        <form class="card" onSubmit=${save(['journal_days'], 'Retention saved')}>
          <h2 style="margin-bottom:14px">Journal</h2>
          <${Field} label="Keep entries, days" hint="Older entries are deleted.">
            <input type="number" min="1" name="retention" value=${s.journal_days} onInput=${(e) => set('journal_days', Number(e.target.value))} /><//>
          <div class="row-actions"><button class="btn primary" type="submit">Save</button></div>
        </form>
      </div>
      <form class="card" onSubmit=${save(['approval_code'], 'Approval code saved')}>
        <div class="card-head"><div><h2>Approval code</h2>
          <div class="sub">Python that runs every time an approval request is created. It gets <code>request</code>, <code>approve_url</code> and <code>reject_url</code>, and has <code>await http_request(url, method="GET", headers=None, body=None)</code> for the network. The value of the last line decides: <code>"approve"</code>, <code>"reject"</code>, or anything else to wait for an address. Secrets it needs, such as a bot token, are written in the code.</div></div></div>
        <${CodeArea} name="approval-code" value=${s.approval_code} onInput=${(v) => set('approval_code', v)} rows="22" placeholder="No approval code: requests wait for someone to open an address." />
        <div class="row-actions">
          ${!s.approval_code && html`<button type="button" class="btn" style="margin-right:auto" onClick=${() => set('approval_code', EXAMPLE)}>Insert an example</button>`}
          <button class="btn primary" type="submit">Save</button>
        </div>
      </form>
    </div>`;
}
