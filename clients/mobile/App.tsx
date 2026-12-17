import { useEffect, useReducer, useRef, useState } from 'react';
import { AppState, FlatList, Modal, Platform, Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import * as SQLite from 'expo-sqlite';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { fetch } from 'expo/fetch';
import { formatSize, makeStorage, message, Sync } from '../../shared/sync';
import { ClipboardSync } from '../../shared/clipboard';
import { chooseDocuments, choosePhotos, localFiles, reserveFiles, saveAttachment } from './files';
import { useIncomingFiles } from './incomingFiles';
import { publishShareSession } from './shareSession';

const secretKey = 'personal-sync-session';
const lanHost = Platform.OS === 'ios' ? process.env.EXPO_PUBLIC_PERSONAL_SYNC_LAN_HOST : undefined;
let shareSessionReady = true;
let database: Promise<SQLite.SQLiteDatabase> | undefined;
function db() {
  database ??= SQLite.openDatabaseAsync('personal-sync.db').then(async (connection) => {
    await connection.execAsync('CREATE TABLE IF NOT EXISTS cache (device TEXT PRIMARY KEY, payload TEXT NOT NULL)');
    return connection;
  });
  return database;
}

const sync = new Sync(makeStorage(
  async () => {
    const value = await SecureStore.getItemAsync(secretKey);
    shareSessionReady = await publishShareSession(value);
    return value;
  },
  async (value) => {
    if (value === null) await SecureStore.deleteItemAsync(secretKey);
    else await SecureStore.setItemAsync(secretKey, value);
    shareSessionReady = await publishShareSession(value);
  },
  async (key) => (await (await db()).getFirstAsync<{ payload: string }>(
    'SELECT payload FROM cache WHERE device = ?', key,
  ))?.payload ?? null,
  async (key, value) => {
    await (await db()).runAsync('INSERT OR REPLACE INTO cache VALUES (?, ?)', key, value);
  },
), fetch as ConstructorParameters<typeof Sync>[1], Crypto.randomUUID, lanHost, localFiles);
const clipboard = new ClipboardSync(
  Clipboard.getStringAsync,
  async (text) => { await Clipboard.setStringAsync(text); },
  (text) => sync.send(text),
  () => Platform.OS === 'android' && AppState.currentState === 'active' && !!sync.session,
  {
    activeDevice: () => AppState.currentState === 'active' ? sync.session?.device_id ?? null : null,
    lastApplied: (device) => SecureStore.getItemAsync(`last-clipboard-${device}`),
    markApplied: (device, id) => SecureStore.setItemAsync(`last-clipboard-${device}`, id),
  },
);
const clipboardPreference = 'personal-sync-auto-clipboard';

function Button({ title, action, disabled = false, secondary = false }: {
  title: string; action: () => void; disabled?: boolean; secondary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={action}
      style={[styles.button, secondary && styles.secondary, disabled && styles.disabled]}
    >
      <Text style={secondary ? styles.secondaryText : styles.buttonText}>{title}</Text>
    </Pressable>
  );
}

function Screen() {
  const [, update] = useReducer((current: number) => current + 1, 0);
  const [server, setServer] = useState(lanHost ? `http://${lanHost}:8787` : '');
  const [code, setCode] = useState('');
  const [name, setName] = useState(Platform.OS === 'ios' ? 'iPhone' : 'Android');
  const [busy, setBusy] = useState(true);
  const [feedback, setFeedback] = useState('');
  const [autoClipboard, setAutoClipboard] = useState(false);
  const [fileBusy, setFileBusy] = useState(false);
  const [sheet, setSheet] = useState<'settings' | null>(null);
  const [fileOptions, setFileOptions] = useState(false);
  const choosingFile = useRef(false);
  const [manualPairing, setManualPairing] = useState(false);
  const { files: sharedFiles, clear: clearSharedFiles } = useIncomingFiles();
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const scanHandled = useRef(false);

  useEffect(() => {
    sync.onUpdate = update;
    sync.onIncoming = (entry) => void clipboard.receive(entry)
      .catch(() => setFeedback('Не удалось записать полученный текст в буфер.'));
    void sync.load().then(async () => {
      const enabled = await SecureStore.getItemAsync(clipboardPreference) === 'on';
      setAutoClipboard(enabled);
      await clipboard.setEnabled(enabled);
      sync.start();
    }).catch((error: unknown) => setFeedback(message(error)))
      .finally(() => setBusy(false));
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        sync.start();
        sync.refresh();
        void clipboard.check().catch(() => {});
      } else {
        clipboard.resetBaseline();
        sync.stop();
      }
    });
    const clipboardChanges = Platform.OS === 'android'
      ? Clipboard.addClipboardListener(() => { void clipboard.check().catch(() => {}); })
      : undefined;
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') sync.refresh();
    }, 15_000);
    return () => {
      subscription.remove();
      clipboardChanges?.remove();
      clearInterval(timer);
      sync.stop();
      sync.onUpdate = () => {};
      sync.onIncoming = () => {};
    };
  }, []);

  function action(work: () => Promise<void>) {
    setFeedback('');
    void work().catch((error: unknown) => setFeedback(message(error)));
  }

  function choose(picker: typeof chooseDocuments, afterQueued?: () => void) {
    if (choosingFile.current) return;
    choosingFile.current = true;
    setFileBusy(true);
    setFileOptions(false);
    action(async () => {
      try {
        const files = await picker();
        if (!files.length) return;
        const { accepted, rejected } = reserveFiles(files);
        try {
          await sync.sendFiles(accepted);
          if (accepted.length === files.length) afterQueued?.();
        } catch (error) {
          accepted.forEach(localFiles.release);
          throw error;
        }
        if (rejected) setFeedback(`Пропущено: ${rejected}. Файл должен быть доступен и занимать до 64 МиБ.`);
      } catch (error) {
        setFeedback(`Файл не добавлен. ${message(error)}`);
      } finally {
        choosingFile.current = false;
        setFileBusy(false);
      }
    });
  }

  async function openScanner() {
    try {
      const permission = cameraPermission?.granted ? cameraPermission : await requestCameraPermission();
      if (!permission.granted) {
        setFeedback('Разреши доступ к камере в настройках или введи код вручную.');
        return;
      }
      scanHandled.current = false;
      setFeedback('');
      setScanning(true);
    } catch {
      setFeedback('Не удалось открыть камеру. Код можно ввести вручную.');
    }
  }

  function readQr(data: string) {
    if (scanHandled.current) return;
    scanHandled.current = true;
    setScanning(false);
    try {
      const payload = JSON.parse(data);
      if (payload?.type !== 'personal-sync-pair'
          || typeof payload.url !== 'string'
          || typeof payload.code !== 'string'
          || !/^[A-Za-z0-9_-]{24}$/.test(payload.code)) {
        throw new Error('invalid_qr');
      }
      setServer(payload.url);
      setCode(payload.code);
      setManualPairing(true);
      setFeedback('Адрес и код заполнены. Нажми «Подключить».');
    } catch {
      setFeedback('Этот QR-код не подходит. Открой панель Personal Sync и выпусти новый.');
    }
  }

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.header}>
        <Text style={styles.heading}>Хранилище</Text>
        {sync.session && <Button title="Настройки" secondary action={() => setSheet('settings')} />}
      </View>
      {sync.session ? (
        <>
          <View style={styles.primaryActions}>
            <View style={styles.pasteGroup}>
            {Platform.OS === 'ios' && Clipboard.isPasteButtonAvailable ? (
              <>
              <Text style={styles.meta}>Отправить из буфера</Text>
              <Clipboard.ClipboardPasteButton
                acceptedContentTypes={['plain-text']}
                displayMode="labelOnly"
                backgroundColor="#174ea6"
                foregroundColor="#ffffff"
                cornerStyle="medium"
                style={styles.paste}
                onPress={(result) => {
                  if ('text' in result && result.text) action(() => sync.send(result.text));
                }}
              />
              </>
            ) : (
              <Button title="Отправить из буфера" action={() => action(async () => {
                const text = await Clipboard.getStringAsync();
                if (text) await sync.send(text);
                else setFeedback('Буфер пуст');
              })} />
            )}
            </View>
            <Button title={fileBusy ? "Выбираем…" : "Прикрепить"} secondary disabled={fileBusy} action={() => setFileOptions(!fileOptions)} />
          </View>
          {fileOptions && (
            <View style={styles.attachmentOptions}>
              <Button title="Файлы" secondary action={() => choose(chooseDocuments)} />
              <Button title="Фото и видео" secondary action={() => choose(choosePhotos)} />
            </View>
          )}
          {sharedFiles.length > 0 && (
            <Button title={`Отправить из «Поделиться» · ${sharedFiles.length}`} disabled={fileBusy}
              action={() => choose(async () => sharedFiles, clearSharedFiles)} />
          )}
          {(feedback || sync.cache.pending.length > 0 || (sync.status && sync.status !== 'Синхронизировано' && sync.status !== 'Устройство подключено'))
            ? <Text style={styles.status} accessibilityLiveRegion="polite">
              {feedback || sync.status}{sync.cache.pending.length ? ` · В очереди: ${sync.cache.pending.length}` : ''}
            </Text>
            : null}
          {sync.cache.pending.filter((item) => item.error).map((item) => (
            <View key={item.id} style={styles.actions}>
              <Text style={styles.error}>{item.error}</Text>
              <Button title="Убрать из очереди" secondary action={() => action(() => sync.dismissFailed(item.id))} />
            </View>
          ))}
          <FlatList
            data={sync.cache.entries}
            keyExtractor={(item) => item.id}
            ListEmptyComponent={<Text style={styles.status}>История пока пуста</Text>}
            renderItem={({ item }) => (
              <Pressable style={styles.entry} onPress={() => action(async () => {
                if (item.kind === 'file') {
                  if (sync.session) await saveAttachment(sync.session, item);
                } else {
                  await clipboard.copy(item.text);
                  setFeedback('Скопировано');
                }
              })} accessibilityHint={item.kind === 'file' ? 'Открывает сохранение файла' : 'Копирует текст'}>
                <Text style={styles.text} numberOfLines={6}>{item.kind === 'file' ? item.file_name : item.text}</Text>
                <Text style={styles.meta}>{item.kind === 'file' ? `${formatSize(item.file_size)} · Скачать` : 'Копировать'}</Text>
              </Pressable>
            )}
          />
          <Modal visible={sheet !== null} transparent animationType="slide" onRequestClose={() => setSheet(null)}>
            <View style={styles.scrim}>
              <SafeAreaView edges={['bottom']} style={styles.sheet}>
                    <Text style={styles.sheetHeading}>Настройки</Text>
                <View style={styles.fileButtons}>
                      <Text style={styles.text}>Автоматический буфер</Text>
                      <Switch accessibilityLabel="Автоматический буфер" value={autoClipboard}
                        onValueChange={(enabled) => action(async () => {
                          await SecureStore.setItemAsync(clipboardPreference, enabled ? 'on' : 'off');
                          setAutoClipboard(enabled);
                          await clipboard.setEnabled(enabled);
                          if (enabled) sync.refresh();
                        })} />
                    </View>
                    <Text style={styles.meta}>{Platform.OS === 'ios'
                      ? 'Входящий текст попадает в буфер, когда открываешь приложение.'
                      : 'Буфер синхронизируется, пока приложение открыто.'}</Text>
                    {Platform.OS === 'ios' && !shareSessionReady && (
                      <Text style={styles.error}>Подпись iOS не дала меню «Поделиться» доступ к подключению.</Text>
                    )}
                    <Button title="Выйти из подключения" secondary action={() => action(async () => {
                      await sync.disconnect();
                      setSheet(null);
                    })} />
                <Button title="Готово" secondary action={() => setSheet(null)} />
              </SafeAreaView>
            </View>
          </Modal>
        </>
      ) : scanning ? (
        <View style={styles.scanner}>
          <Text style={styles.status}>Наведи камеру на QR-код с панели сервера.</Text>
          <CameraView
            style={styles.camera}
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={({ data }) => readQr(data)}
            onMountError={() => {
              setScanning(false);
              setFeedback('Камера недоступна. Введи код вручную.');
            }}
          />
          <Button title="Закрыть камеру" secondary action={() => setScanning(false)} />
        </View>
      ) : (
        <View style={styles.actions}>
          <Text style={styles.status}>Для подключения открой QR-код на сервере.</Text>
          <Button title="Сканировать QR" disabled={busy} action={() => void openScanner()} />
          {!manualPairing ? <Button title="Ввести код вручную" secondary action={() => setManualPairing(true)} /> : <>
          <TextInput style={styles.input} placeholder="https://сервер" autoCapitalize="none" autoCorrect={false} keyboardType="url" value={server} onChangeText={setServer} />
          <TextInput style={styles.input} placeholder="Код подключения" autoCapitalize="none" autoCorrect={false} value={code} onChangeText={setCode} />
          <TextInput style={styles.input} placeholder="Имя устройства" value={name} onChangeText={setName} />
          <Button title="Подключить" disabled={busy || !server.trim() || !code.trim() || !name.trim()} action={() => action(async () => {
            setBusy(true);
            try {
              await sync.pair(server, code, name, Platform.OS === 'ios' ? 'ios' : 'android');
              setCode('');
              sync.start();
            } catch (error) {
              setFeedback(error instanceof TypeError ? 'Проверь адрес сервера и подключение.' : message(error));
            } finally {
              setBusy(false);
            }
          })} />
          </>}
          {feedback ? <Text style={styles.error}>{feedback}</Text> : null}
        </View>
      )}
    </SafeAreaView>
  );
}

export default function App() {
  return <SafeAreaProvider><Screen /></SafeAreaProvider>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 20, paddingVertical: 12, backgroundColor: '#f5f7fb' },
  heading: { fontSize: 32, fontWeight: '700', color: '#15263b', marginBottom: 8 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  status: { color: '#47576e', marginBottom: 12 },
  actions: { gap: 8, marginBottom: 14 },
  input: { borderWidth: 1, borderColor: '#bbc8da', backgroundColor: '#fff', borderRadius: 9, padding: 12, color: '#15263b' },
  button: { minHeight: 44, backgroundColor: '#174ea6', borderRadius: 9, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  buttonText: { color: '#fff', fontWeight: '600' },
  secondary: { backgroundColor: '#e5ebf5' },
  secondaryText: { color: '#173960', fontWeight: '600' },
  disabled: { opacity: 0.45 },
  entry: { padding: 12, backgroundColor: '#fff', borderRadius: 9, marginBottom: 8 },
  meta: { color: '#47576e', fontSize: 12, marginBottom: 4 },
  text: { color: '#15263b', fontSize: 16 },
  error: { color: '#982b2b', marginBottom: 8 },
  paste: { width: '100%', height: 44 },
  scanner: { flex: 1, gap: 8 },
  camera: { flex: 1, maxHeight: 420, backgroundColor: '#15263b' },
  fileButtons: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  primaryActions: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginBottom: 12 },
  pasteGroup: { flex: 1 },
  attachmentOptions: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  scrim: { flex: 1, backgroundColor: '#0f1b3c70', justifyContent: 'flex-end' },
  sheet: { padding: 20, gap: 10, borderTopLeftRadius: 16, borderTopRightRadius: 16, backgroundColor: '#f5f7fb' },
  sheetHeading: { color: '#15263b', fontSize: 22, fontWeight: '700', marginBottom: 4 },
});
