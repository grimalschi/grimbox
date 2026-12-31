// Operations on approvals (section 19).
import { decide, listWaiting } from '../approvals.ts';
import { operation, missing, id } from './registry.ts';

operation({
  name: 'approval_list',
  reads: true,
  description: 'Lists what waits for the decision of the admin, each with the `advice` that boxes have given about it, if somebody was asked: calls that need approval, more calls of a tool than its limit lets through, calls of one form that are to need no approval any more, and sites that a box wants to reach. How others ended is in the journal, which journal_read returns with the outcome "approval".',
  input: {},
  run: () => listWaiting(),
});

operation({
  name: 'approval_decide',
  description: 'Approves or rejects what waits. With always it holds for good: sites come on the list of the box, and a larger limit is the limit of the tool from then on; approved once, it holds until the time of the limit is over. Calls of one form are always approved for good. A box cannot decide about its own request.',
  input: {
    id,
    decision: { enum: ['approve', 'always', 'reject'] },
    sites: { type: 'array', items: { type: 'string' }, description: 'Of several sites those that are approved; the others are rejected. All of them if this is left out' },
  },
  required: ['id', 'decision'],
  run: (b) => {
    const result = decide(b.id, b.decision, b.sites);
    if (!result) throw missing('There is nothing to decide with this identifier, or not in this way: a call is approved once, and only sites in part.');
    return result;
  },
});
