// What a hosted agent does for others (HA-24), in its settings: how many tools it has, and the way to
// them. They are on the page of its connection, like those of a server.
import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router';
import { plural } from '@/lib/format.ts';
import { Note, Section, table } from '@/components/page.tsx';
import { Tag } from '@/components/tag.tsx';

type Agent = {
  connection: { id: number; name: string; tools_total: number; tools_to_review: number } | null;
  // The files that are no tool, although they lie where the tools are.
  misunderstood: { file: string; reason: string }[];
};

export function AgentTools({ agent: { connection: c, misunderstood } }: { agent: Agent }) {
  return (
    <Section title="Tools for others" description={<>What other agents can have this agent do. {c
      ? <>It declares the tools itself, in its folder <code>tools</code>. You try them, turn them on and set their rules at its connection.</>
      : <>There is nothing yet. Tell it in a chat what it is to do for others: it writes a file for it into its folder <code>tools</code>, and you turn the tool on.</>}</>}>
      {c && (
        <Link to={`/connections/${c.id}`} data-testid="agent-tools" className={`${table.row} flex items-center gap-2.5 border-y py-2.5 pr-1 pl-1.5`}>
          <span className="font-mono text-[13px] font-medium">{c.name}</span>
          <span className="text-[13px] text-muted-foreground">{plural(c.tools_total, 'tool')}</span>
          {c.tools_to_review > 0 && <Tag color="orange">{c.tools_to_review} to review</Tag>}
          <ChevronRight className="ml-auto size-4 text-faint transition-colors group-hover/row:text-muted-foreground" />
        </Link>
      )}
      {misunderstood.length > 0 && (
        <div className="mt-4 first:mt-0" data-testid="misunderstood">
          <Note kind="warn" title="Some files of the agent are not understood.">
            Ask it to correct them; <code>hub check</code> tells it the same.
            <ul className="mt-1.5">{misunderstood.map(({ file, reason }) => <li key={file}><code>{file}</code>: {reason}.</li>)}</ul>
          </Note>
        </div>
      )}
    </Section>
  );
}
