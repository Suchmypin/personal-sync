import { useEffect, useReducer, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { fetch } from '@tauri-apps/plugin-http';
import { formatSize, makeStorage, message, Sync } from '../../../shared/sync';
import { ClipboardSync } from '../../../shared/clipboard';
import './style.css';

const sync = new Sync(makeStorage(
  () => invoke<string | null>('session_read'),
  (value) => invoke<void>('session_write', { value }),
  (key) => invoke<string | null>('cache_read', { key }),
  (key, value) => invoke<void>('cache_write', { key, value }),
), (url, options) => fetch(url, { ...options, maxRedirections: 0 }), () => crypto.randomUUID());
const clipboard = new ClipboardSync(
  () => invoke<string>('clipboard_read'),
  (text) => invoke<void>('clipboard_write', { text }),
  (text) => sync.send(text),
  () => !!sync.session,
  {
    activeDevice: () => sync.session?.device_id ?? null,
    lastApplied: async (device) => localStorage.getItem(`last-clipboard-${device}`),
    markApplied: async (device, id) => localStorage.setItem(`last-clipboard-${device}`, id),
  },
);
const clipboardPreference = 'personal-sync-auto-clipboard';

function App() {
  const [, update] = useReducer((current: number) => current + 1, 0);
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(true);
  const [server, setServer] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('Linux');
  const [settings, setSettings] = useState(false);
  const [autoClipboard, setAutoClipboard] = useState(
    () => localStorage.getItem(clipboardPreference) === 'on',
  );

  function run(work: () => Promise<void>) {
    setFeedback('');
    void work().catch((error: unknown) => setFeedback(message(error)));
  }

  async function send() {
    if (!sync.session) return;
    const text = await invoke<string>('clipboard_read');
    if (text) await sync.send(text);
    else setFeedback('Буфер пуст');
  }

  async function copy(text = sync.latest?.text) {
    if (!text) return;
    await clipboard.copy(text);
    setFeedback('Скопировано');
  }

  useEffect(() => {
    sync.onUpdate = update;
    sync.onIncoming = (entry) => void clipboard.receive(entry)
      .catch(() => setFeedback('Не удалось записать полученный текст в буфер KDE.'));
    void sync.load().then(async () => {
      await clipboard.setEnabled(localStorage.getItem(clipboardPreference) === 'on');
      sync.start();
    }).catch((error: unknown) => setFeedback(message(error)))
      .finally(() => setBusy(false));
    const unlisten = listen<string>('clipboard-action', ({ payload }) => {
      if (payload === 'send') run(send);
      if (payload === 'copy') run(() => copy());
    });
    const watchClipboard = listen('clipboard-changed', () => {
      void clipboard.check().catch(() => {});
    });
    const timer = setInterval(() => sync.refresh(), 15_000);
    return () => {
      void unlisten.then((unsubscribe) => unsubscribe());
      void watchClipboard.then((unsubscribe) => unsubscribe());
      clearInterval(timer);
      sync.stop();
      sync.onUpdate = () => {};
      sync.onIncoming = () => {};
    };
  }, []);

  function pair(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    run(async () => {
      try {
        await sync.pair(server, code, name, 'linux');
        setCode('');
        await clipboard.check();
        sync.start();
      } finally {
        setBusy(false);
      }
    });
  }

  return (
    <main>
      <header className="top">
        <h1>Хранилище</h1>
        {sync.session && <button className="secondary" aria-expanded={settings}
          onClick={() => setSettings(!settings)}>{settings ? 'Готово' : 'Настройки'}</button>}
      </header>
      {sync.session ? (
        <>
          {(feedback || sync.cache.pending.length > 0 || (sync.status && sync.status !== 'Синхронизировано' && sync.status !== 'Устройство подключено'))
            && <p role="status">{feedback || sync.status}{sync.cache.pending.length ? ` · В очереди: ${sync.cache.pending.length}` : ''}</p>}
          {settings ? (
            <section aria-label="Настройки" className="settings">
              <label className="toggle">
                <input type="checkbox" checked={autoClipboard} onChange={(event) => {
                  const enabled = event.target.checked;
                  localStorage.setItem(clipboardPreference, enabled ? 'on' : 'off');
                  setAutoClipboard(enabled);
                  run(async () => {
                    await clipboard.setEnabled(enabled);
                    if (enabled) sync.refresh();
                  });
                }} />
                Автоматический буфер
              </label>
              <p>Передаёт текст в обе стороны, пока Personal Sync работает в трее.</p>
              <div className="actions">
                <button className="secondary" onClick={() => run(async () => {
                  try {
                    await invoke('enable_shortcuts');
                    setFeedback('Горячие клавиши подключены');
                  } catch {
                    setFeedback('Не удалось подключить горячие клавиши. Команды доступны в трее.');
                  }
                })}>Горячие клавиши</button>
                <button className="secondary" onClick={() => run(async () => {
                  await sync.disconnect();
                  clipboard.resetBaseline();
                  setSettings(false);
                })}>Выйти из подключения</button>
              </div>
            </section>
          ) : <>
          <div className="actions">
            <button onClick={() => run(send)}>Отправить из буфера</button>
            <button className="secondary" disabled={!sync.latest} onClick={() => run(() => copy())}>Скопировать полученное</button>
          </div>
          {sync.cache.pending.filter((item) => item.error).map((item) => (
            <div className="actions" key={item.id}>
              <span className="error">{item.error}</span>
              <button className="secondary" onClick={() => run(() => sync.dismissFailed(item.id))}>Убрать из очереди</button>
            </div>
          ))}
          <section aria-label="История">
            {sync.cache.entries.length === 0 && <p>История пока пуста</p>}
            {sync.cache.entries.map((entry) => (
              <article key={entry.id}>
                <div>
                  <div className="entry-text">{entry.kind === 'file' ? entry.file_name : entry.text}</div>
                  {entry.kind === 'file' && <small>{formatSize(entry.file_size)}</small>}
                </div>
                  {entry.kind === 'file' ? (
                    <button className="secondary" onClick={() => run(async () => {
                      if (await invoke<boolean>('download_file', { id: entry.id, name: entry.file_name, size: entry.file_size })) {
                        setFeedback('Файл сохранён');
                      }
                    })}>Скачать</button>
                  ) : <button className="secondary" onClick={() => run(() => copy(entry.text))}>Скопировать</button>}
              </article>
            ))}
          </section>
          </>}
        </>
      ) : (
        <form onSubmit={pair}>
          <p role="status">{feedback || 'Подключи устройство по одноразовому коду.'}</p>
          <label>Сервер<input required value={server} placeholder="https://сервер" onChange={(event) => setServer(event.target.value)} /></label>
          <label>Код подключения<input required autoComplete="off" value={code} onChange={(event) => setCode(event.target.value)} /></label>
          <label>Имя устройства<input required value={name} onChange={(event) => setName(event.target.value)} /></label>
          <button disabled={busy}>Подключить</button>
        </form>
      )}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
