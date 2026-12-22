// Signing in to Claude from the page: `claude auth login` tells an address to open and waits for
// the code that is shown there. All agents of the hub use the sign-in that is made here.

// What a page shows of it. Without one, no sign-in is going on.
export type Step = { address?: string; isChecking?: boolean; error?: string; done?: boolean };

export class SignIn {
  step: Step | undefined;
  private process: Bun.Subprocess<'pipe', 'pipe', 'pipe'> | undefined;

  constructor(private readonly tell: (step?: Step) => void, private readonly env: Record<string, string | undefined>) {}

  private become(step?: Step): void {
    this.step = step;
    this.tell(step);
  }

  // Begins, or begins again.
  start(): void {
    this.process?.kill();
    // It would open the address in a browser of its own machine.
    const process = Bun.spawn(['claude', 'auth', 'login'], { env: { ...this.env, BROWSER: 'true' }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    this.process = process;
    this.become({});
    void this.follow(process);
  }

  private async follow(process: Bun.Subprocess<'pipe', 'pipe', 'pipe'>): Promise<void> {
    let printed = '';
    const read = async (stream: ReadableStream<Uint8Array>) => {
      const decoder = new TextDecoder();
      for await (const bytes of stream) {
        printed += decoder.decode(bytes, { stream: true });
        const address = printed.match(/https:\/\/\S+(?=\s)/)?.[0];
        if (address && !this.step?.address && this.process === process) this.become({ address });
      }
    };
    await Promise.all([read(process.stdout), read(process.stderr)]);
    const failed = await process.exited;
    if (this.process !== process) return;
    this.process = undefined;
    this.become(failed ? { error: printed.trim().split('\n').at(-1) } : { done: true });
    if (!failed) this.step = undefined;
  }

  stop(): void {
    this.process?.kill();
    this.process = undefined;
    this.become();
  }

  // The code that Claude showed.
  enter(code: string): void {
    if (!this.process) return;
    this.become({ ...this.step, isChecking: true });
    void this.process.stdin.write(`${code.trim()}\n`);
  }
}
