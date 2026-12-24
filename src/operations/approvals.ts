// Operations on approval requests (section 10).
import { listApprovals, decideById } from '../approvals.ts';
import { operation, missing, id } from './registry.ts';

operation({
  name: 'approval_list',
  description: 'Lists the approval requests: the waiting ones, and the last hundred that ended with how each ended. Requests sent to an approval function are listed too. The addresses that decide a request are not listed: secret_show returns them.',
  input: {
    ended: { type: 'boolean', description: 'Whether to list the ended ones too; they are listed if this is left out' },
  },
  run: (b) => listApprovals(b.ended !== false),
});

operation({
  name: 'approval_decide',
  description: 'Approves or rejects a waiting approval request. It does the same as a POST to the address of the request. A request for sites can also be approved with always: they are then put on the list of their container and stay open for good.',
  input: {
    id,
    decision: { enum: ['approve', 'always', 'reject'] },
    sites: { type: 'array', items: { type: 'string' }, description: 'Of a request for several sites, those that are approved; the others are rejected. All of them if this is left out' },
  },
  required: ['id', 'decision'],
  run: (b) => {
    const result = decideById(b.id, b.decision, b.sites);
    if (!result) throw missing(b.decision === 'always' || b.sites ? 'There is no such request for sites, and only those can be approved for good or in part.' : 'There is no such approval request.');
    return result;
  },
});
