export type Platform = 'android' | 'ios' | 'linux';
export type Session = { url: string; device_id: string; token: string; tls_spki_sha256?: string };
type EntryBase = {
  id: string;
  source_device_id: string;
  created_at: string;
};
export type TextEntry = EntryBase & { kind: 'text'; text: string };
export type FileEntry = EntryBase & { kind: 'file'; file_name: string; file_size: number };
export type Entry = TextEntry | FileEntry;

type PendingText = { id: string; text: string; error?: string };
export type PendingFile = { id: string; name: string; uri: string; error?: string };
type Pending = PendingText | PendingFile;
type Cache = { historyRevision?: string; cursor: string; entries: Entry[]; pending: Pending[]; withFiles?: true };
type Page = {
  events: { entry: Entry }[];
  next_cursor: string;
  history_revision?: string;
  has_more: boolean;
};

export type Storage = {
  loadSession(): Promise<Session | null>;
  saveSession(value: Session | null): Promise<void>;
  loadCache(key: string): Promise<Cache | null>;
  saveCache(key: string, value: Cache): Promise<void>;
};

type Transport = (url: string, options: RequestInit) => Promise<Response>;
class InvalidServerUrl extends Error {}

const empty = (): Cache => ({ cursor: '0', entries: [], pending: [], withFiles: true });

export const MAX_FILE_BYTES = 64 * 1024 * 1024;
export const formatSize = (size: number) => size >= 1024 * 1024
  ? `${(size / (1024 * 1024)).toFixed(1)} МиБ`
  : size >= 1024 ? `${(size / 1024).toFixed(1)} КиБ` : `${size} Б`;

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}

export function message(error: unknown): string {
  if (error instanceof InvalidServerUrl) return error.message;
  if (error instanceof HttpError) {
    if (error.status === 401) return 'Подключение отозвано. Подключи устройство заново.';
    if (error.status === 403) return 'Код неверный, просрочен или уже использован.';
    if (error.code === 'storage_quota_exceeded') return 'Хранилище вложений LocalSync заполнено. Лимит — 5 ГБ.';
    if (error.status === 413) return error.code === 'file_too_large' ? 'Файл превышает 64 МиБ.' : 'Текст занимает больше 256 КиБ.';
    if (error.status === 429) return 'Слишком много попыток. Попробуй через минуту.';
    if (error.status === 409) return 'Идентификатор записи уже занят.';
    if (error.status === 400) return 'Проверь введённые данные или содержимое буфера.';
  }
  return 'Действие не выполнено. Проверь подключение или доступ к локальному хранилищу.';
}

function baseUrl(value: string) {
  const invalid = () => new InvalidServerUrl('Введи полный адрес HTTPS. HTTP доступен только на этом устройстве.');
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw invalid();
  }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
      || url.username || url.password || url.search || url.hash) {
    throw invalid();
  }
  return url.href.replace(/\/+$/, '');
}

export class Sync {
  session: Session | null = null;
  cache = empty();
  connection: 'checking' | 'online' | 'error' | 'revoked' = 'checking';
  status = '';
  onUpdate = () => {};
  onHistoryReset = () => {};
  onIncoming = (entry: TextEntry) => { void entry; };
  private queue: Promise<unknown> = Promise.resolve();
  private streaming?: AbortController;
  private refreshQueued = false;
  private refreshAgain = false;

  constructor(
    private storage: Storage,
    private transport: Transport,
    private newId: () => string,
    private localFiles?: {
      upload(file: PendingFile, url: string, token: string, signal: AbortSignal, pinned?: boolean): Promise<{ status: number; body: string } | null>;
      release(file: PendingFile): void;
    },
  ) {}

  get latest() {
    return this.cache.entries.find((entry): entry is TextEntry =>
      entry.kind === 'text' && entry.source_device_id !== this.session?.device_id);
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work);
    this.queue = next.catch(() => {});
    return next;
  }

  private async request<T>(path: string, session: Session | null, data?: unknown, url = session?.url) {
    const headers: Record<string, string> = {};
    if (session) headers.Authorization = `Bearer ${session.token}`;
    if (data) headers['Content-Type'] = 'application/json';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await this.transport(`${url}${path}`, {
        method: data ? 'POST' : 'GET',
        headers,
        signal: controller.signal,
        body: data ? JSON.stringify(data) : undefined,
        redirect: 'error',
      });
      if (!response.ok) {
        const failure = await response.json().catch(() => ({}));
        throw new HttpError(response.status, failure.code ?? 'http_error');
      }
      return response.status === 204 ? undefined as T : (await response.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async latestText(session: Session) {
    return this.request<TextEntry | undefined>('/v1/entries/latest', session);
  }

  async load() {
    const session = await this.storage.loadSession();
    if (session) {
      const saved = await this.storage.loadCache(session.device_id);
      this.cache = saved?.withFiles ? saved : { ...empty(), pending: saved?.pending ?? [] };
      this.session = session;
    }
    this.onUpdate();
  }

  pair(address: string, code: string, name: string, platform: Platform, pin?: string) {
    return this.exclusive(async () => {
      const url = baseUrl(address);
      const credentials = await this.request<Omit<Session, 'url'>>('/v1/pairing/claim', null, {
        code: code.trim(), name: name.trim(), platform,
      }, url);
      const session = { url, ...credentials, tls_spki_sha256: pin };
      await this.storage.saveSession(session);
      this.session = session;
      this.cache = empty();
      this.connection = 'online';
      this.status = 'Устройство подключено';
      this.onUpdate();
    });
  }

  disconnect() {
    this.stop();
    return this.exclusive(async () => {
      await this.storage.saveSession(null);
      this.session = null;
      this.cache = empty();
      this.connection = 'checking';
      this.status = '';
      this.onUpdate();
    });
  }

  send(text: string) {
    return this.exclusive(async () => {
      if (!this.session || !text.length) return;
      await this.save({ ...this.cache, pending: [...this.cache.pending, { id: this.newId(), text }] });
      this.status = 'В очереди на отправку';
      this.onUpdate();
    }).then(() => this.refresh());
  }

  sendFiles(files: PendingFile[]) {
    return this.exclusive(async () => {
      if (files.length === 0) return;
      if (!this.session) throw new HttpError(401, 'missing_session');
      await this.save({ ...this.cache, pending: [...this.cache.pending, ...files] });
      this.status = 'В очереди на отправку';
      this.onUpdate();
    }).then(() => this.refresh());
  }

  private async upload(session: Session, file: PendingFile) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    try {
      const response = await this.localFiles?.upload(file, `${session.url}/v1/files/${file.id}`, session.token, controller.signal, !!session.tls_spki_sha256);
      if (!response) return 'Локальная копия файла недоступна.';
      if (response.status < 200 || response.status >= 300) {
        let code = response.status === 413 ? 'file_too_large' : 'http_error';
        try {
          code = JSON.parse(response.body).code ?? code;
        } catch { /* Прокси может вернуть ошибку без JSON. */ }
        throw new HttpError(response.status, code);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  dismissFailed(id: string) {
    return this.exclusive(async () => {
      const discarded = this.cache.pending.find((item) => item.id === id && item.error);
      await this.save({
        ...this.cache,
        pending: this.cache.pending.filter((item) => item.id !== id || !item.error),
      });
      if (discarded && 'uri' in discarded) this.localFiles?.release(discarded);
    });
  }

  private async save(next: Cache) {
    if (!this.session) return;
    await this.storage.saveCache(this.session.device_id, next);
    this.cache = next;
    this.onUpdate();
  }

  refresh() {
    if (!this.session) return;
    if (this.refreshQueued) {
      this.refreshAgain = true;
      return;
    }
    this.refreshQueued = true;
    void this.exclusive(async () => {
      const session = this.session;
      if (!session) return;
      const previousStatus = this.status;
      const previousConnection = this.connection;
      try {
        for (const pending of this.cache.pending) {
          if (pending.error) continue;
          let error: string | undefined;
          try {
            if ('uri' in pending) {
              error = await this.upload(session, pending);
            } else {
              await this.request('/v1/entries', session, { id: pending.id, kind: 'text', text: pending.text });
            }
          } catch (failure) {
            if (!(failure instanceof HttpError) || ![400, 409, 413].includes(failure.status)) throw failure;
            error = message(failure);
          }
          await this.save({
            ...this.cache,
            pending: this.cache.pending.flatMap((item) =>
              item.id !== pending.id ? [item] : error ? [{ ...item, error }] : []),
          });
          if (!error && 'uri' in pending) this.localFiles?.release(pending);
        }
        let more = true;
        while (more) {
          const page = await this.request<Page>(`/v1/changes?include_files=true&after=${this.cache.cursor}`, session);
          if (page.history_revision !== undefined && page.history_revision !== (this.cache.historyRevision ?? '0')) {
            await this.save({ ...this.cache, historyRevision: page.history_revision, entries: [], cursor: '0' });
            this.onHistoryReset();
            continue;
          }
          if (page.events.length) {
            const entries = page.events.map((event) => event.entry).reverse();
            await this.save({ ...this.cache, cursor: page.next_cursor, entries: [...entries, ...this.cache.entries].slice(0, 200) });
          }
          more = page.has_more;
        }
        if (this.latest) this.onIncoming(this.latest);
        this.connection = 'online';
        this.status = 'Синхронизировано';
      } catch (error) {
        this.connection = error instanceof HttpError && error.status === 401 ? 'revoked' : 'error';
        this.status = message(error);
      }
      if (this.status !== previousStatus || this.connection !== previousConnection) this.onUpdate();
    }).finally(() => {
      this.refreshQueued = false;
      if (this.refreshAgain) {
        this.refreshAgain = false;
        this.refresh();
      }
    });
  }

  start() {
    if (this.streaming || !this.session) return;
    const session = this.session;
    const controller = new AbortController();
    this.streaming = controller;
    this.refresh();
    void this.watch(session, controller.signal);
  }

  stop() {
    this.streaming?.abort();
    this.streaming = undefined;
  }

  private async watch(session: Session, signal: AbortSignal) {
    while (!signal.aborted) {
      try {
        const response = await this.transport(`${session.url}/v1/events`, {
          headers: { Authorization: `Bearer ${session.token}` }, signal, redirect: 'error',
        });
        if (response.status === 401) {
          this.refresh();
          return;
        }
        if (!response.ok || !response.body) break;
        const reader = response.body.getReader();
        try {
          // SSE только сигнализирует о необходимости перечитать журнал.
          while (!(await reader.read()).done && !signal.aborted) this.refresh();
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      } catch {
        if (signal.aborted) return;
      }
      if (!signal.aborted) {
        this.refresh();
        await new Promise((resolve) => setTimeout(resolve, 3_000));
      }
    }
  }
}

export function makeStorage(
  readSecret: () => Promise<string | null>,
  writeSecret: (value: string | null) => Promise<void>,
  readCache: (key: string) => Promise<string | null>,
  writeCache: (key: string, value: string) => Promise<void>,
): Storage {
  return {
    loadSession: async () => {
      const raw = await readSecret();
      return raw ? JSON.parse(raw) as Session : null;
    },
    saveSession: (value) => writeSecret(value ? JSON.stringify(value) : null),
    loadCache: async (key) => {
      const raw = await readCache(key);
      return raw ? JSON.parse(raw) as Cache : null;
    },
    saveCache: (key, value) => writeCache(key, JSON.stringify(value)),
  };
}
