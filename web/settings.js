// Settings: the ones of AD-5.
import { html, useState, useEffect, op, useLoad, attempt, PageHead, Loading, LoadError, Field } from './lib.js';

export function SettingsPage() {
  const { data, error } = useLoad(() => op('settings_get'));
  const [s, setS] = useState(null);
  useEffect(() => { if (data) setS({ ...data, wait_min: data.approval_wait_s / 60 }); }, [data]);
  if (error) return html`<${LoadError} error=${error} />`;
  if (!s) return html`<${Loading} />`;
  const set = (k, v) => setS({ ...s, [k]: v });
  const save = (changes, done) => async (e) => {
    e.preventDefault();
    await attempt(() => op('settings_update', changes()), done);
  };
  return html`
    <${PageHead} title="Settings" sub="Settings of the whole hub." />
    <div style="max-width:640px">
      <form class="card" onSubmit=${save(() => ({ approval_wait_s: Math.round(Number(s.wait_min) * 60) }), 'Waiting time saved')}>
        <h2 style="margin-bottom:14px">Approvals</h2>
        <${Field} label="A request waits, in minutes" hint="After this the call fails and the agent receives an error.">
          <input type="number" min="0.1" step="any" name="approval-wait" value=${s.wait_min} onInput=${(e) => set('wait_min', e.target.value)} /><//>
        <div class="row-actions"><button class="btn primary" type="submit">Save</button></div>
      </form>
      <form class="card" onSubmit=${save(() => ({ idle_s: s.idle_s, stop_s: s.stop_s }), 'Defaults saved')}>
        <h2 style="margin-bottom:14px">Containers</h2>
        <div class="grid2">
          <${Field} label="Idle time, seconds" hint="A server or a function sleeps after this long without use, unless it sets its own.">
            <input type="number" min="1" name="idle" value=${s.idle_s} onInput=${(e) => set('idle_s', Number(e.target.value))} /><//>
          <${Field} label="Stop time, seconds" hint="Time to save state when stopped, before a kill.">
            <input type="number" min="0" name="stop" value=${s.stop_s} onInput=${(e) => set('stop_s', Number(e.target.value))} /><//>
        </div>
        <div class="row-actions"><button class="btn primary" type="submit">Save</button></div>
      </form>
      <form class="card" onSubmit=${save(() => ({ journal_days: s.journal_days }), 'Retention saved')}>
        <h2 style="margin-bottom:14px">Journal</h2>
        <${Field} label="Keep entries, days" hint="Older entries are deleted, and ended approval requests with them.">
          <input type="number" min="1" name="retention" value=${s.journal_days} onInput=${(e) => set('journal_days', Number(e.target.value))} /><//>
        <div class="row-actions"><button class="btn primary" type="submit">Save</button></div>
      </form>
    </div>`;
}
