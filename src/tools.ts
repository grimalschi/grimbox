// Discovery and review of tools (section 7) and what agents are shown (R-2, R-3).
import crypto from 'node:crypto';
import { all, run, tx, parseTool, type Tool, type ToolDef } from './db.ts';

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const keys = Object.keys(v as object).filter((k) => (v as any)[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((v as any)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

// The stored part of a reported tool (TL-2).
export function toDefinition(t: any): ToolDef {
  const d: ToolDef = { name: t.name, inputSchema: t.inputSchema ?? { type: 'object' } };
  if (t.title !== undefined) d.title = t.title;
  if (t.description !== undefined) d.description = t.description;
  if (t.outputSchema !== undefined) d.outputSchema = t.outputSchema;
  if (t.annotations !== undefined) d.annotations = t.annotations;
  return d;
}

export function sameDefinition(a: ToolDef, b: ToolDef): boolean {
  return canonical(a) === canonical(b);
}

export function toolsOf(connectionId: number): Tool[] {
  return all('SELECT * FROM tools WHERE connection_id = ? ORDER BY name', connectionId).map(parseTool);
}

// Whether calls of a tool need approval: the admin has set it, or the agent that has the tool (HA-25).
export const needsApproval = (t: Tool) => t.approval || !!t.definition.agent?.approval;

// Whether the admin has to look at a tool: it is new or has changed.
export const toReview = (t: Tool) => !t.missing && (!t.confirmed || !!t.pending);

// Applies what a server reported at start (TL-1, TL-4, TL-5, TL-6).
export function refreshTools(connectionId: number, reported: ToolDef[]): void {
  const existing = new Map(toolsOf(connectionId).map((t) => [t.name, t]));
  const seen = new Set<string>();
  tx(() => {
    for (const def of reported) {
      seen.add(def.name);
      const t = existing.get(def.name);
      if (!t) {
        run('INSERT INTO tools (connection_id, name, definition) VALUES (?, ?, ?)', connectionId, def.name, JSON.stringify(def));
      } else if (sameDefinition(t.definition, def) && !t.pending && !t.missing) {
        // Nothing is new.
      } else if (!t.confirmed) {
        // Never reviewed: nothing to keep, simply take the latest definition.
        run('UPDATE tools SET definition = ?, pending = NULL, missing = 0 WHERE id = ?', JSON.stringify(def), t.id);
      } else if (sameDefinition(t.definition, def)) {
        run('UPDATE tools SET pending = NULL, missing = 0 WHERE id = ?', t.id);
      } else {
        run('UPDATE tools SET pending = ?, missing = 0 WHERE id = ?', JSON.stringify(def), t.id);
      }
    }
    for (const t of existing.values()) {
      if (seen.has(t.name) || t.missing) continue;
      // What an agent took back before the admin accepted it leaves nothing behind.
      if (t.definition.agent && !t.confirmed) run('DELETE FROM tools WHERE id = ?', t.id);
      else run('UPDATE tools SET missing = 1 WHERE id = ?', t.id);
    }
  });
}

// A mark of everything the server of a connection reports now. It changes when any definition
// changes, so a confirmation can say which definitions the admin looked at (TL-7).
export function reviewMark(connectionId: number): string {
  const reported = toolsOf(connectionId).map((t) => [t.name, t.pending ?? t.definition, t.missing]);
  return crypto.createHash('sha256').update(canonical(reported)).digest('hex').slice(0, 16);
}

// Accepts the reported definition of each named tool (TL-7, first step), provided the server has
// reported nothing else since the review that `mark` comes from. Returns whether it did.
export function confirmTools(connectionId: number, names: string[] | 'all', mark: string): boolean {
  return tx(() => {
    if (reviewMark(connectionId) !== mark) return false;
    for (const t of toolsOf(connectionId)) {
      if (names !== 'all' && !names.includes(t.name)) continue;
      if (t.pending) run('UPDATE tools SET definition = pending, pending = NULL, confirmed = 1 WHERE id = ?', t.id);
      else run('UPDATE tools SET confirmed = 1 WHERE id = ?', t.id);
    }
    return true;
  });
}

export function enableTools(connectionId: number, names: string[] | 'all', enabled: boolean): void {
  tx(() => {
    for (const t of toolsOf(connectionId)) {
      if (names === 'all' || names.includes(t.name)) run('UPDATE tools SET enabled = ? WHERE id = ?', enabled ? 1 : 0, t.id);
    }
  });
}

// Top-level `const` properties of a narrowed schema: the fixed values (R-3).
export function fixedValues(schema: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const props = schema?.properties;
  if (props && typeof props === 'object') {
    for (const [k, v] of Object.entries<any>(props)) if (v && typeof v === 'object' && 'const' in v) out[k] = v.const;
  }
  return out;
}

// The input schema agents see: the narrowed schema if there is one, without fixed values.
export function agentSchema(t: Tool): any {
  if (!t.rule_schema) return t.definition.inputSchema;
  const fixed = Object.keys(fixedValues(t.rule_schema));
  if (!fixed.length) return t.rule_schema;
  const s = structuredClone(t.rule_schema);
  for (const k of fixed) delete s.properties[k];
  if (Array.isArray(s.required)) s.required = s.required.filter((r: string) => !fixed.includes(r));
  return s;
}
