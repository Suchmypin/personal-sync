import { memo, useEffect, useReducer, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, AppState, Button as NativeButton, FlatList, Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import * as SQLite from 'expo-sqlite';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { fetch } from 'expo/fetch';
import { Check, ClipboardPlus, Copy, Download, FileText, Images, LogOut, Paperclip, Settings } from 'lucide-react-native';
import { formatSize, makeStorage, message, Sync, type Entry, type FileEntry, type Session } from '../../shared/sync';
import { ClipboardSync } from '../../shared/clipboard';
import { chooseDocuments, choosePhotos, loadAttachment, localFiles, openAttachment, reserveFiles } from './files';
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

const accent = '#174ea6';
const muted = '#526177';

function AttachmentPreview({ entry, session }: { entry: FileEntry; session: Session | null }) {
  const [unavailable, setUnavailable] = useState(false);
  const canPreview = session && entry.file_size <= 8 * 1024 * 1024 && /\.(png|jpe?g|webp|gif|heic|heif)$/i.test(entry.file_name);
  return (
    <View style={styles.thumbnail}>
      {canPreview && !unavailable ? (
        <Image
          accessibilityLabel="Предпросмотр изображения"
          source={{ uri: `${session.url}/v1/files/${entry.id}`, headers: { Authorization: `Bearer ${session.token}` } }}
          resizeMode="cover"
          style={styles.thumbnailImage}
          onError={() => setUnavailable(true)}
        />
      ) : <FileText size={23} color={accent} />}
    </View>
  );
}

type FileAction = 'preview' | 'copy' | 'share';
type FileFeedback = { id: string; state: 'download' | 'open' | 'error'; progress?: number; action: FileAction };

const FeedCard = memo(function FeedCard({ entry, session, copied, transfer, onPress }: {
  entry: Entry;
  session: Session | null;
  copied: boolean;
  transfer?: FileFeedback;
  onPress: (entry: Entry, action?: FileAction) => void;
}) {
  const file = entry.kind === 'file';
  const working = transfer?.state === 'download' || transfer?.state === 'open';
  const caption = transfer?.state === 'download' ? `Загрузка…${transfer.progress ? ` ${transfer.progress}%` : ''}`
    : transfer?.state === 'open' ? 'Файл готов'
    : transfer?.state === 'error' ? 'Сбой · Повторить'
    : file ? formatSize(entry.file_size) : undefined;
  const text = file ? entry.file_name : entry.text;
  return (
    <View style={styles.entry}>
      <Pressable
        style={({ pressed }) => [styles.entryHit, pressed && styles.entryPressed]}
        onPress={() => onPress(entry, transfer?.state === 'error' ? transfer.action : 'preview')}
        disabled={working}
        accessibilityRole="button"
        accessibilityLabel={text}
        accessibilityState={{ busy: working, disabled: working }}
        accessibilityHint={file ? 'Открывает предпросмотр файла' : 'Копирует текст'}>
        {file && <AttachmentPreview entry={entry} session={session} />}
        <View style={styles.entryBody}>
          <Text style={styles.text} numberOfLines={file ? 2 : 5}>{text}</Text>
          {caption && <Text numberOfLines={1} style={[styles.meta, transfer?.state === 'error' && styles.errorText]}>{caption}</Text>}
        </View>
        {!file && (copied ? <Check size={19} color="#258159" /> : <Copy size={18} color={muted} />)}
      </Pressable>
      {file && (working ? <View style={styles.cardIcon}><ActivityIndicator size="small" color={accent} /></View> : (
        <>
          {Platform.OS === 'ios' && <Pressable style={styles.cardIcon} accessibilityRole="button"
            accessibilityLabel="Скопировать файл" onPress={() => onPress(entry, 'copy')}>
            {copied ? <Check size={19} color="#258159" /> : <Copy size={19} color={muted} />}
          </Pressable>}
          <Pressable style={styles.cardIcon} accessibilityRole="button"
            accessibilityLabel="Поделиться файлом или сохранить" onPress={() => onPress(entry, 'share')}>
            <Download size={19} color={muted} />
          </Pressable>
        </>
      ))}
    </View>
  );
});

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
  const [copiedId, setCopiedId] = useState<string>();
  const [toast, setToast] = useState('');
  const [fileFeedback, setFileFeedback] = useState<FileFeedback>();
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const downloading = useRef(false);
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
      clearTimeout(toastTimer.current);
      sync.stop();
      sync.onUpdate = () => {};
      sync.onIncoming = () => {};
    };
  }, []);

  function showToast(value: string) {
    clearTimeout(toastTimer.current);
    setToast(value);
    toastTimer.current = setTimeout(() => {
      setToast('');
      setCopiedId(undefined);
    }, 1900);
    AccessibilityInfo.announceForAccessibility(value);
  }

  const openEntry = useRef((entry: Entry, action: FileAction = 'preview') => {
    if (entry.kind === 'text') {
      void clipboard.copy(entry.text).then(() => {
        setCopiedId(entry.id);
        showToast('Скопировано');
      }).catch(() => showToast('Не удалось скопировать'));
      return;
    }
    if (!sync.session) return;
    if (downloading.current) {
      showToast('Дождись завершения загрузки');
      return;
    }
    downloading.current = true;
    setFileFeedback({ id: entry.id, state: 'download', action });
    void loadAttachment(
      sync.session, entry,
      (progress) => setFileFeedback({ id: entry.id, state: 'download', progress, action }),
    ).then(async (file) => {
      setFileFeedback({ id: entry.id, state: 'open', action });
      await openAttachment(file, action);
      if (action === 'copy') {
        setCopiedId(entry.id);
        showToast('Файл скопирован');
      }
      setFileFeedback(undefined);
    }).catch(() => setFileFeedback({ id: entry.id, state: 'error', action }))
      .finally(() => { downloading.current = false; });
  }).current;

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

  const connected = sync.status === 'Синхронизировано' || sync.status === 'Устройство подключено';
  const checking = busy || (!!sync.session && !sync.status);
  const connectionLabel = connected ? 'Подключено' : checking ? 'Подключение…'
    : sync.session ? 'Ожидает синхронизации' : 'Не подключено';

  return (
    <SafeAreaView edges={['left', 'right']} style={styles.screen}>
      <SafeAreaView edges={['top']} style={styles.headerPanel}>
      <View style={styles.header}>
        <View>
          <Text style={styles.heading}>LocalSync</Text>
          <View style={styles.connection}>
            <View style={[styles.dot, connected && styles.dotConnected]} />
            <Text style={styles.connectionText}>{connectionLabel}
              {sync.cache.pending.length > 0 ? ` · В очереди: ${sync.cache.pending.length}` : ''}
            </Text>
          </View>
        </View>
        {sync.session && (
          <Pressable accessibilityRole="button" accessibilityLabel="Настройки"
            style={styles.settingsButton} onPress={() => setSheet('settings')}>
            <Settings size={22} color={accent} />
          </Pressable>
        )}
      </View>
      </SafeAreaView>
      {sync.session ? (
        <>
          {sharedFiles.length > 0 && (
            <Button title={`Отправить из «Поделиться» · ${sharedFiles.length}`} disabled={fileBusy}
              action={() => choose(async () => sharedFiles, clearSharedFiles)} />
          )}
          <FlatList
            style={styles.feed}
            contentContainerStyle={styles.feedContent}
            data={sync.cache.entries}
            keyExtractor={(item) => item.id}
            ListEmptyComponent={<Text style={styles.status}>История пока пуста</Text>}
            maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 24 }}
            refreshing={false}
            onRefresh={() => sync.refresh()}
            ListHeaderComponent={sync.cache.pending.some((item) => item.error) ? (
              <View>{sync.cache.pending.filter((item) => item.error).map((item) => (
                <View key={item.id} style={styles.actions}>
                  <Text style={styles.error}>{item.error}</Text>
                  <Button title="Убрать из очереди" secondary action={() => action(() => sync.dismissFailed(item.id))} />
                </View>
              ))}</View>
            ) : undefined}
            renderItem={({ item }) => (
              <FeedCard entry={item} session={sync.session} copied={copiedId === item.id}
                transfer={fileFeedback?.id === item.id ? fileFeedback : undefined} onPress={openEntry} />
            )}
          />
          <SafeAreaView edges={['bottom']} style={styles.dock}>
            {!!(toast || feedback) && (
              <View pointerEvents="none" style={styles.notice} accessibilityLiveRegion="polite">
                <Text style={styles.noticeText}>{toast || feedback}</Text>
              </View>
            )}
            {fileOptions && (
              <View style={styles.attachmentOptions}>
                <Pressable style={styles.fileOption} accessibilityRole="button" onPress={() => choose(chooseDocuments)}>
                  <FileText size={19} color={accent} /><Text style={styles.secondaryText}>Файлы</Text>
                </Pressable>
                <Pressable style={styles.fileOption} accessibilityRole="button" onPress={() => choose(choosePhotos)}>
                  <Images size={19} color={accent} /><Text style={styles.secondaryText}>Фото и видео</Text>
                </Pressable>
              </View>
            )}
            <View style={styles.primaryActions}>
              <View style={styles.pasteGroup}>
                <Pressable style={styles.pasteFallback} accessibilityRole="button" onPress={() => action(async () => {
                  const text = await Clipboard.getStringAsync();
                  if (text) await sync.send(text);
                  else showToast('В буфере нет текста');
                })}>
                  <ClipboardPlus size={20} color="#fff" /><Text style={styles.buttonText}>Вставить</Text>
                </Pressable>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="Прикрепить файл"
                accessibilityState={{ expanded: fileOptions, disabled: fileBusy }}
                disabled={fileBusy} onPress={() => setFileOptions(!fileOptions)}
                style={[styles.attach, fileOptions && styles.attachSelected, fileBusy && styles.disabled]}>
                {fileBusy ? <ActivityIndicator size="small" color={accent} /> : <Paperclip size={20} color={accent} />}
                <Text style={styles.secondaryText}>{fileBusy ? 'Выбор…' : 'Файл'}</Text>
              </Pressable>
            </View>
          </SafeAreaView>
          <Modal visible={sheet !== null} animationType="slide" presentationStyle="pageSheet"
            allowSwipeDismissal onRequestClose={() => setSheet(null)}>
            <SafeAreaView style={styles.settingsSheet}>
              <View style={styles.settingsHeader}>
                <Text accessibilityRole="header" style={styles.sheetHeading}>Настройки</Text>
                <NativeButton title="Готово" color={accent} onPress={() => setSheet(null)} />
              </View>
              <ScrollView contentContainerStyle={styles.settingsContent} alwaysBounceVertical={false}>
                {!connected && !!sync.status && <Text style={styles.errorText}>{sync.status}</Text>}
                <View style={styles.settingsCard}>
                  <View style={styles.settingsRow}>
                    <View style={styles.settingIcon}><ClipboardPlus size={19} color={accent} /></View>
                    <Text style={styles.settingsLabel}>Автоматический буфер</Text>
                    <Switch accessibilityLabel="Автоматический буфер" value={autoClipboard}
                    trackColor={{ true: accent }}
                    onValueChange={(enabled) => action(async () => {
                      await SecureStore.setItemAsync(clipboardPreference, enabled ? 'on' : 'off');
                      setAutoClipboard(enabled);
                      await clipboard.setEnabled(enabled);
                      if (enabled) sync.refresh();
                    })} />
                  </View>
                  <Text style={styles.settingsDescription}>{Platform.OS === 'ios'
                    ? 'Входящий текст попадает в буфер, когда открываешь приложение.'
                    : 'Буфер синхронизируется, пока приложение открыто.'}</Text>
                </View>
                {Platform.OS === 'ios' && !shareSessionReady && (
                  <Text style={styles.error}>Подпись iOS не дала меню «Поделиться» доступ к подключению.</Text>
                )}
                <Pressable accessibilityRole="button"
                  style={({ pressed }) => [styles.settingsRow, styles.settingsCard, pressed && styles.entryPressed]}
                  onPress={() => action(async () => {
                    await sync.disconnect();
                    setSheet(null);
                  })}>
                  <View style={styles.settingIcon}><LogOut size={18} color="#982b2b" /></View>
                  <Text style={[styles.settingsLabel, styles.errorText]}>Выйти из подключения</Text>
                </Pressable>
              </ScrollView>
            </SafeAreaView>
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
  screen: { flex: 1, backgroundColor: '#f1f4f9' },
  heading: { fontSize: 26, fontWeight: '700', letterSpacing: -.7, color: '#15263b' },
  headerPanel: { backgroundColor: '#fff', borderBottomLeftRadius: 22, borderBottomRightRadius: 22, marginBottom: 10 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8, paddingHorizontal: 16 },
  connection: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 4 },
  connectionText: { color: muted, fontSize: 13 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#9a6621' },
  dotConnected: { backgroundColor: '#258159' },
  settingsButton: { width: 46, height: 46, borderRadius: 15, backgroundColor: '#edf2fa', alignItems: 'center', justifyContent: 'center' },
  feed: { flex: 1 },
  feedContent: { paddingBottom: 6, paddingHorizontal: 14 },
  status: { color: '#47576e', marginBottom: 12 },
  actions: { gap: 8, marginBottom: 14, marginHorizontal: 14 },
  input: { borderWidth: 1, borderColor: '#bbc8da', backgroundColor: '#fff', borderRadius: 9, padding: 12, color: '#15263b' },
  button: { minHeight: 44, backgroundColor: '#174ea6', borderRadius: 9, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  buttonText: { color: '#fff', fontWeight: '600' },
  secondary: { backgroundColor: '#e5ebf5' },
  secondaryText: { color: '#173960', fontWeight: '600' },
  disabled: { opacity: 0.45 },
  entry: { flexDirection: 'row', alignItems: 'center', paddingRight: 4, backgroundColor: '#fff', borderRadius: 15, marginBottom: 8, overflow: 'hidden' },
  entryHit: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, minHeight: 52 },
  cardIcon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  entryPressed: { backgroundColor: '#e5ebf5' },
  entryBody: { flex: 1 },
  thumbnail: { width: 62, height: 62, borderRadius: 10, overflow: 'hidden', backgroundColor: '#edf2fa', alignItems: 'center', justifyContent: 'center' },
  thumbnailImage: { width: '100%', height: '100%' },
  meta: { color: '#47576e', fontSize: 12, marginBottom: 4 },
  text: { color: '#15263b', fontSize: 16 },
  error: { color: '#982b2b', marginBottom: 8 },
  errorText: { color: '#982b2b' },
  scanner: { flex: 1, gap: 8 },
  camera: { flex: 1, maxHeight: 420, backgroundColor: '#15263b' },
  primaryActions: { flexDirection: 'row', alignItems: 'stretch', gap: 10 },
  dock: { paddingTop: 10, paddingBottom: 8, paddingHorizontal: 14, backgroundColor: '#fff', borderTopLeftRadius: 22, borderTopRightRadius: 22, borderColor: '#e5ebf5', borderTopWidth: StyleSheet.hairlineWidth },
  pasteFallback: { minHeight: 50, backgroundColor: accent, borderRadius: 12, flexDirection: 'row', gap: 7, alignItems: 'center', justifyContent: 'center' },
  attach: { minWidth: 88, minHeight: 50, paddingHorizontal: 11, backgroundColor: '#edf2fa', borderRadius: 12, flexDirection: 'row', gap: 7, alignItems: 'center', justifyContent: 'center' },
  attachSelected: { backgroundColor: '#dce8f9' },
  fileOption: { flex: 1, minHeight: 46, backgroundColor: '#edf2fa', borderRadius: 12, flexDirection: 'row', gap: 7, alignItems: 'center', justifyContent: 'center' },
  pasteGroup: { flex: 1 },
  attachmentOptions: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  notice: { position: 'absolute', bottom: '100%', alignSelf: 'center', zIndex: 2, maxWidth: '96%', borderRadius: 14, paddingVertical: 9, paddingHorizontal: 15, backgroundColor: '#22354f' },
  noticeText: { color: '#fff', fontSize: 14, textAlign: 'center' },
  settingsSheet: { flex: 1, backgroundColor: '#f1f4f9' },
  settingsHeader: { minHeight: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, backgroundColor: '#fff', borderBottomLeftRadius: 22, borderBottomRightRadius: 22 },
  settingsContent: { padding: 14, gap: 10 },
  settingsCard: { backgroundColor: '#fff', borderRadius: 15 },
  settingsRow: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 8 },
  settingIcon: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', backgroundColor: '#edf2fa', borderRadius: 10 },
  settingsDescription: { color: muted, fontSize: 13, paddingHorizontal: 12, paddingBottom: 12 },
  settingsLabel: { flex: 1, color: '#15263b', fontSize: 16 },
  sheetHeading: { color: '#15263b', fontSize: 22, fontWeight: '700' },
});
