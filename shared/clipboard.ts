type Incoming = { id: string; text: string };

export class ClipboardSync {
  enabled = false;
  private observed?: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private read: () => Promise<string>,
    private write: (text: string) => Promise<void>,
    private send: (text: string) => Promise<void>,
    private canRead: () => boolean,
    private receiver: {
      activeDevice(): string | null;
      lastApplied(device: string): Promise<string | null>;
      markApplied(device: string, id: string): Promise<void>;
    },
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
      if (!this.enabled || !this.canRead()) return;
      const current = await this.read();
      if (!this.enabled || !this.canRead()) return;
      const previous = this.observed;
      this.observed = current;
      if (current && previous !== undefined && current !== previous) await this.send(current);
    });
  }

  copy(text: string) {
    return this.run(async () => {
      await this.write(text);
      this.observed = text;
    });
  }

  receive(entry: Incoming) {
    return this.run(async () => {
      const device = this.receiver.activeDevice();
      if (!this.enabled || !device) return;
      if (await this.receiver.lastApplied(device) === entry.id) return;
      if (!this.enabled || this.receiver.activeDevice() !== device) return;
      await this.write(entry.text);
      this.observed = entry.text;
      await this.receiver.markApplied(device, entry.id);
    });
  }
}
