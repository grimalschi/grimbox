// Operations on the journal (section 21) and on the settings (AD-5).
import { lookAgain } from '../allowances.ts';
import { all, get, getSettings, saveSettings } from '../db.ts';
import { operation, missing, id, text } from './registry.ts';

const parsed = ({ went, advice, ...row }: any) => ({ ...row, arguments: JSON.parse(row.arguments) });
// What stands below an entry: the steps of a session, and what advisers have said of a call.
const below = (id: number): any[] => all('SELECT * FROM journal WHERE parent_id = ? ORDER BY id', id);
const adviceOf = (rows: any[]) => rows.filter((row) => row.advice).map((row) => ({ ...parsed(row), said: JSON.parse(row.advice) }));

operation({
  name: 'journal_read',
  reads: true,
  description: 'Reads the journal, newest first: every call of a tool, of a webhook and of a task, every request for sites, and every time a box published something, with who came, what was called, the arguments, the outcome and the duration. A session is one entry; journal_get returns its steps.',
  input: {
    q: text('Only entries that contain this text'),
    box_id: { type: 'integer', description: 'Only entries of this box: what it asked others for, what others asked it for, and calls about which it gave advice' },
    outcome: text('Only entries with this outcome; "not ok" for everything that did not succeed; "approval" for what needed approval'),
    before: { type: 'integer', description: 'Only entries older than the entry with this identifier' },
    limit: { type: 'integer', minimum: 1, maximum: 200, description: 'How many entries; 50 when not given' },
  },
  run: (b) => {
    const where: string[] = ['j.parent_id IS NULL'];
    const args: unknown[] = [];
    const q = b.q?.trim();
    if (q) {
      const has = (row: string) => ['tool', 'called', 'caller', 'arguments', 'reason'].map((column) => `${row}.${column} LIKE ?`).join(' OR ');
      where.push(`(${has('j')} OR EXISTS (SELECT 1 FROM journal c WHERE c.parent_id = j.id AND (${has('c')})))`);
      args.push(...Array(10).fill(`%${q}%`));
    }
    if (b.box_id) {
      // Advice stands below the call, which can be a step of a session.
      where.push(`(? IN (j.caller_id, j.called_id) OR j.id IN (SELECT COALESCE(p.parent_id, p.id) FROM journal c JOIN journal p ON p.id = c.parent_id WHERE c.advice IS NOT NULL AND c.called_id = ?))`);
      args.push(b.box_id, b.box_id);
    }
    if (b.outcome === 'not ok') where.push(`j.outcome NOT IN ('ok', 'running')`);
    // Of a session the steps may have needed it.
    else if (b.outcome === 'approval') where.push('(j.approval IS NOT NULL OR EXISTS (SELECT 1 FROM journal c WHERE c.parent_id = j.id AND c.approval IS NOT NULL))');
    else if (b.outcome) { where.push('j.outcome = ?'); args.push(b.outcome); }
    if (b.before) { where.push('j.id < ?'); args.push(b.before); }
    return all(`SELECT j.*, (SELECT COUNT(*) FROM journal c WHERE c.parent_id = j.id AND c.advice IS NULL) AS steps FROM journal j WHERE ${where.join(' AND ')} ORDER BY j.id DESC LIMIT ?`, ...args, b.limit ?? 50)
      .map(({ work, ...row }) => parsed(row));
  },
});

operation({
  name: 'journal_get',
  reads: true,
  description: 'Returns one entry of the journal, for a session with its steps. `advice` is what advisers have said of the call while it waited for approval. `work` is what a box did and printed on the way, or what it offers since it published.',
  input: { id },
  required: ['id'],
  run: (b) => {
    const row = get('SELECT * FROM journal WHERE id = ?', b.id);
    if (!row) throw missing('There is no such entry.');
    const rows = below(row.id);
    return { ...parsed(row), advice: adviceOf(rows), steps: rows.filter((it) => !it.advice).map((step) => ({ ...parsed(step), advice: adviceOf(below(step.id)) })) };
  },
});

operation({
  name: 'settings_get',
  reads: true,
  description: 'Returns the settings of the hub.',
  input: {},
  run: () => getSettings(),
});

operation({
  name: 'settings_update',
  description: 'Changes settings of the hub. What is not given stays as it is.',
  input: {
    approval_wait_s: { type: 'integer', minimum: 1, maximum: 2_000_000, description: 'How long what needs approval waits for a decision, in seconds' },
    calls_per_hour: { type: 'integer', minimum: 1, maximum: 999_999, description: 'How often a box can call a tool within an hour before the admin is asked, and how many requests a webhook takes. A slot or a webhook can say another limit' },
    journal_days: { type: 'integer', minimum: 1, description: 'How many days entries of the journal and emails are kept' },
  },
  run: (b) => {
    saveSettings({ ...getSettings(), ...b });
    lookAgain();
    return getSettings();
  },
});
