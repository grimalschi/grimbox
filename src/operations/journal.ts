// Operations on the journal (section 18), the settings (AD-5) and the summary the sidebar shows.
import { all, get, getSettings, saveSettings } from '../db.ts';
import { endSession, isOpen } from '../sessions.ts';
import { operation, missing, conflict, id, text, LONGEST_S } from './registry.ts';

operation({
  name: 'journal_read',
  description: 'Reads the journal, newest first: every call of a tool with its endpoint, key, connection, arguments, outcome and duration. A run of eval_code and a session with a hosted agent are one entry each; journal_get returns the calls and the steps in them.',
  input: {
    q: text('Only entries that contain this text'),
    endpoint: text('Only entries of this endpoint'),
    outcome: text('Only entries with this outcome; "not ok" for everything that did not succeed; "approval" for calls that needed approval'),
    before: { type: 'integer', description: 'Only entries older than the entry with this identifier' },
    limit: { type: 'integer', minimum: 1, maximum: 200, description: 'How many entries; 50 when not given' },
  },
  run: (b) => {
    const where: string[] = ['j.parent_id IS NULL'];
    const args: unknown[] = [];
    const q = b.q?.trim();
    if (q) {
      where.push(`(j.tool LIKE ? OR j.connection LIKE ? OR j.key_label LIKE ? OR j.arguments LIKE ? OR j.reason LIKE ? OR j.code LIKE ?
        OR EXISTS (SELECT 1 FROM journal c WHERE c.parent_id = j.id AND (c.tool LIKE ? OR c.connection LIKE ? OR c.arguments LIKE ?)))`);
      args.push(...Array(9).fill(`%${q}%`));
    }
    if (b.endpoint) { where.push('j.endpoint = ?'); args.push(b.endpoint); }
    if (b.outcome === 'not ok') where.push(`j.outcome NOT IN ('ok', 'running')`);
    else if (b.outcome === 'approval') where.push('j.approval IS NOT NULL');
    else if (b.outcome) { where.push('j.outcome = ?'); args.push(b.outcome); }
    if (b.before) { where.push('j.id < ?'); args.push(b.before); }
    const rows = all(`SELECT j.*, (SELECT COUNT(*) FROM journal c WHERE c.parent_id = j.id) AS calls FROM journal j
      WHERE ${where.join(' AND ')} ORDER BY j.id DESC LIMIT ?`, ...args, b.limit ?? 50);
    return rows.map(({ work, ...r }) => ({ ...r, arguments: JSON.parse(r.arguments) }));
  },
});

operation({
  name: 'journal_get',
  description: 'Returns one entry of the journal; for a run of eval_code also its source and the calls it made, for a session its steps. `work` is what a hosted agent did and printed on the way.',
  input: { id },
  required: ['id'],
  run: (b) => {
    const row = get('SELECT * FROM journal WHERE id = ?', b.id);
    if (!row) throw missing('There is no such entry.');
    const children = all('SELECT * FROM journal WHERE parent_id = ? ORDER BY id', row.id).map((r) => ({ ...r, arguments: JSON.parse(r.arguments) }));
    return { ...row, arguments: JSON.parse(row.arguments), children, is_open: isOpen(row.id) };
  },
});

operation({
  name: 'session_end',
  description: 'Ends a session with a hosted agent that still goes on, by its entry in the journal. If a step is being taken at this moment, it is not known afterwards whether it was done.',
  input: { id },
  required: ['id'],
  run: (b) => {
    if (!isOpen(b.id)) throw conflict('This session has ended already.');
    endSession(b.id, 'The admin ended it.');
  },
});

const wholeNumber = (minimum: number, description: string) => ({ type: 'integer', minimum, description });
const duration = (minimum: number, description: string) => ({ ...wholeNumber(minimum, description), maximum: LONGEST_S });

operation({
  name: 'settings_get',
  description: 'Returns the settings of the hub.',
  input: {},
  run: () => getSettings(),
});

operation({
  name: 'settings_update',
  description: 'Changes settings of the hub. What is not given stays as it is.',
  input: {
    approval_wait_s: duration(1, 'How long an approval request waits for a decision, in seconds'),
    idle_s: duration(1, 'How long a container keeps running after its last use when its server, function or agent does not say, in seconds'),
    stop_s: duration(0, 'How long a container is given to save its state when stopped, when its server, function or agent does not say, in seconds'),
    journal_days: wholeNumber(1, 'How many days entries of the journal and emails are kept'),
  },
  run: (b) => {
    const s = { ...getSettings(), ...b };
    saveSettings(s);
    return s;
  },
});

operation({
  name: 'summary_get',
  description: 'Returns how many approval requests wait for a decision and how many tools wait for review.',
  input: {},
  run: () => ({
    approvals_waiting: get<{ n: number }>(`SELECT COUNT(*) AS n FROM approvals WHERE status = 'waiting'`)!.n,
    tools_to_review: get<{ n: number }>('SELECT COUNT(*) AS n FROM tools WHERE missing = 0 AND (confirmed = 0 OR pending IS NOT NULL)')!.n,
  }),
});
