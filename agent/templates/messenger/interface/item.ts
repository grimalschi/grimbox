// What a page shows of a chat: a list of items, and how they change. The chat, the server and the
// page all keep the list and tell each other its changes.
export type Item = {
  id: string;
  // What a person said, what Claude said and thought, a tool it used, and a remark in between.
  kind: 'user' | 'text' | 'thinking' | 'tool' | 'note';
  text?: string;
  // The message it is a part of. A fork can begin after it.
  at?: string;
  // The files a person attached, or those that Claude names and that are there.
  files?: string[];
  // Pictures that a tool returned.
  pictures?: string[];
  // Of what a person said: Claude has not read it yet, because it is at work.
  waits?: boolean;
  bad?: boolean;
  // Claude Code is not signed in to Claude, which is why there is no answer.
  signIn?: boolean;
  // Of a thought: how long it took.
  seconds?: number;
  // Of a tool: what it was given, what it returned, and whether it has ended.
  name?: string;
  input?: Record<string, any>;
  result?: string;
  done?: boolean;
  // It waits for a person to answer, and what was answered to each question.
  asks?: boolean;
  answers?: Record<string, string>;
  // The tool that started the subagent which did this.
  parent?: string;
};
// The items of a chat by their identifiers, in their order.
export type Items = Map<string, Item>;

export type State = 'idle' | 'working' | 'asking';
export type Change = {
  // An item, or a part of one, which is added to what is known of it.
  item?: Pick<Item, 'id'> & Partial<Item>;
  // Text that is added to an item.
  more?: { id: string; text: string };
  drop?: string;
  state?: State;
  // Since when it is at work, and with what if the items do not show that.
  since?: number;
  doing?: string;
  // What goes on in the background, also while Claude is not at work.
  tasks?: string[];
};

export function apply(items: Items, { item, more, drop }: Change): void {
  if (drop) items.delete(drop);
  // What a tool returned is of no use without the tool.
  if (item && (item.kind || items.has(item.id))) {
    const [said, answer] = [...items.values()].slice(-2);
    // What was said without a sign-in is said again after it, so the first time is not shown.
    if (item.kind === 'user' && answer?.signIn) {
      items.delete(said.id);
      items.delete(answer.id);
    }
    items.set(item.id, { ...items.get(item.id), ...item } as Item);
  }
  const grown = more && items.get(more.id);
  if (grown) items.set(grown.id, { ...grown, text: (grown.text ?? '') + more.text });
}
