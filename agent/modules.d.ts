// What the interfaces use of packages that are installed in the container only, for the type check.
declare module '@anthropic-ai/claude-agent-sdk' {
  type Folder = { dir: string };
  export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  export type PermissionResult = { behavior: 'allow'; updatedInput?: Record<string, unknown> } | { behavior: 'deny'; message: string };
  export type SDKUserMessage = { type: 'user'; uuid?: `${string}-${string}-${string}-${string}-${string}`; message: { role: 'user'; content: string }; parent_tool_use_id: string | null };
  export type Query = AsyncGenerator<{ type: string }> & {
    initializationResult(): Promise<{ models: object[]; commands: object[] }>;
    interrupt(): Promise<unknown>;
    setModel(model?: string): Promise<void>;
    applyFlagSettings(settings: { effortLevel: EffortLevel | null }): Promise<void>;
    close(): void;
  };
  export function query(params: {
    prompt: AsyncIterable<SDKUserMessage>;
    options: Record<string, unknown> & {
      stderr: (text: string) => void;
      canUseTool: (name: string, input: Record<string, unknown>, options: { toolUseID: string; signal: AbortSignal }) => Promise<PermissionResult>;
    };
  }): Query;
  export function listSessions(options: Folder & { includeWorktrees: boolean; includeProgrammatic?: boolean }):
    Promise<{ sessionId: string; summary: string; customTitle?: string; firstPrompt?: string; tag?: string; lastModified: number; createdAt?: number }[]>;
  export function renameSession(id: string, title: string, options: Folder): Promise<void>;
  export function tagSession(id: string, tag: string | null, options: Folder): Promise<void>;
  export function deleteSession(id: string, options: Folder): Promise<void>;
  export function forkSession(id: string, options: Folder & { upToMessageId?: string; title?: string }): Promise<{ sessionId: string }>;
}
declare module 'croner' {
  export class Cron {
    constructor(pattern: string, options: { timezone: string; paused: true });
    nextRun(after: Date): Date | null;
  }
}
declare module 'cronstrue' {
  const cronstrue: { toString(expression: string, options: { use24HourTimeFormat: boolean }): string };
  export default cronstrue;
}
declare module 'react-markdown' {
  export default function Markdown(props: {
    children: string;
    remarkPlugins?: unknown[];
    rehypePlugins?: unknown[];
    urlTransform?: (url: string) => string;
    components?: Partial<Record<string, (props: { children?: import('react').ReactNode; className?: string; href?: string; src?: string; alt?: string; style?: import('react').CSSProperties }) => import('react').ReactNode>>;
  }): import('react').ReactNode;
}
declare module 'rehype-highlight';
declare module 'remark-breaks';
declare module 'remark-gfm';
