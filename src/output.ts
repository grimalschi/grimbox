// The last lines that a program has printed (MS-5), for the admin. Secret values are masked as a line is
// kept: a box that is allowed to read it must not find one there.
import { mask } from './mask.ts';

const LINES_MAX = 200;
const LINE_MAX = 2000;

export class Output {
  private readonly lines: string[] = [];
  private partial = '';
  private readonly secrets: () => string[];

  constructor(secrets: () => string[]) {
    this.secrets = secrets;
  }

  add(text: string): void {
    const parts = (this.partial + text).split('\n');
    this.partial = parts.pop()!.slice(-LINE_MAX);
    this.lines.push(...parts.map((line) => mask(line, this.secrets()).slice(0, LINE_MAX)));
    if (this.lines.length > LINES_MAX) this.lines.splice(0, this.lines.length - LINES_MAX);
  }

  text(last = LINES_MAX): string {
    return [...this.lines, ...(this.partial ? [mask(this.partial, this.secrets())] : [])].slice(-last).join('\n');
  }
}
