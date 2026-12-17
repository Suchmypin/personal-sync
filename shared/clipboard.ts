export class ClipboardSync {
  enabled = false;
  private observed?: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private read: () => Promise<string>,
    private write: (text: string) => Promise<void>,
    private send: (text: string) => Promise<void>,
    private available: () => boolean,
  ) {}

  private run<T>(task: () => Promise<T>) {
    const operation = this.queue.then(task);
    this.queue = operation.catch(() => {});
    return operation;
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
    this.observed = undefined;
    return enabled ? this.check() : Promise.resolve();
  }

  resetBaseline() {
    this.observed = undefined;
  }

  check() {
    return this.run(async () => {
      if (!this.enabled || !this.available()) return;
      const current = await this.read();
      if (!this.enabled || !this.available()) return;
      const previous = this.observed;
      this.observed = current;
      if (current && previous !== undefined && current !== previous) await this.send(current);
    });
  }

  copy(text: string, automatic = false) {
    return this.run(async () => {
      if (automatic && !this.enabled) return;
      await this.write(text);
      this.observed = text;
    });
  }
}
