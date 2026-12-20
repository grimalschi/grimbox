// Operations on approval requests (section 10).
import { listApprovals, decideById } from '../approvals.ts';
import { operation, missing, id } from './registry.ts';

operation({
  name: 'approval_list',
  description: 'Lists the approval requests: the waiting ones, and the last hundred that ended with how each ended. Requests sent to an approval function are listed too. The addresses that decide a request are not listed: secret_show returns them.',
  input: {},
  run: () => listApprovals(),
});

operation({
  name: 'approval_decide',
  description: 'Approves or rejects a waiting approval request. It does the same as a POST to the address of the request.',
  input: { id, decision: { enum: ['approve', 'reject'] } },
  required: ['id', 'decision'],
  run: (b) => {
    const result = decideById(b.id, b.decision);
    if (!result) throw missing('There is no such approval request.');
    return result;
  },
});
