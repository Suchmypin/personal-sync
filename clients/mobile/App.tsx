import { memo, useContext, useDeferredValue, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Appearance, AppState, Button as NativeButton, FlatList, Image, Linking, Modal, Platform, Pressable, ScrollView, StatusBar, StyleSheet, Switch, Text, TextInput, useColorScheme, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import * as SQLite from 'expo-sqlite';
import * as Haptics from 'expo-haptics';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { fetch } from 'expo/fetch';
import type { File } from 'expo-file-system';
import { Image as CachedImage } from 'expo-image';
import { Check, ChevronRight, CircleAlert, CircleCheck, ClipboardList, ClipboardPlus, Clock3, Copy, Download, FileText, FolderOpen, Images, Info, LogOut, MessageSquare, Monitor, Moon, Paperclip, Settings, Sun, Type, Upload } from 'lucide-react-native';
import { formatSize, makeStorage, message, Sync, type Entry, type FileEntry, type Session } from '../../shared/sync';
import { ClipboardSync } from '../../shared/clipboard';
import { chooseDocuments, choosePhotos, clearReceivedFiles, loadAttachment, localFiles, openAttachment, reserveFiles, setServerTrust } from './files';
import { useIncomingFiles } from './incomingFiles';
import { publishShareSession } from './shareSession';
import { isPhoto, PhotoThumbnail, PhotoViewer } from './photos';
import { TextComposer } from './TextComposer';
import { CopyLatestButton, CopyMark } from './CopyControls';
import { HistoryTools } from './HistoryTools';
import { allHistory, filterHistory } from './history';
import { darkTheme, iconSize, lightTheme, themePreference, themes, ThemeContext, type StatusTone, type Theme } from './theme';
import { CloseButton } from './CloseButton';
import { WidgetPaste } from './WidgetPaste';

const isIOS = Platform.OS === 'ios';
const canAutoClipboard = Platform.OS === 'android';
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
    let value = await SecureStore.getItemAsync(secretKey);
    if (value && lanHost) {
      const session = JSON.parse(value) as Session;
      const legacyAddress = `http://${lanHost}:8787`;
      if (session.url === legacyAddress) {
        value = JSON.stringify({ ...session, url: `https://${lanHost}:8787` });
        await SecureStore.setItemAsync(secretKey, value);
      }
    }
    const saved = value ? JSON.parse(value) as Session : null;
    await setServerTrust(saved?.url ?? null, saved?.tls_spki_sha256 ?? null);
    shareSessionReady = await publishShareSession(value);
    return value;
  },
  async (value) => {
    if (value === null) {
      await SecureStore.deleteItemAsync(secretKey);
      await setServerTrust(null, null);
    }
    else await SecureStore.setItemAsync(secretKey, value);
    shareSessionReady = await publishShareSession(value);
  },
  async (key) => (await (await db()).getFirstAsync<{ payload: string }>(
    'SELECT payload FROM cache WHERE device = ?', key,
  ))?.payload ?? null,
  async (key, value) => {
    await (await db()).runAsync('INSERT OR REPLACE INTO cache VALUES (?, ?)', key, value);
  },
), fetch as ConstructorParameters<typeof Sync>[1], Crypto.randomUUID, localFiles);
const clipboard = new ClipboardSync(
  Clipboard.getStringAsync,
  async (text) => {
    if (!await Clipboard.setStringAsync(text)) throw new Error('Clipboard write failed');
  },
  (text) => sync.send(text),
  () => canAutoClipboard && AppState.currentState === 'active' && !!sync.session,
  {
    activeDevice: () => canAutoClipboard && AppState.currentState === 'active' ? sync.session?.device_id ?? null : null,
    lastApplied: (device) => SecureStore.getItemAsync(`last-clipboard-${device}`),
    markApplied: (device, id) => SecureStore.setItemAsync(`last-clipboard-${device}`, id),
  },
);
const clipboardPreference = 'personal-sync-auto-clipboard';
const qrReadyMessage = 'Адрес и код заполнены. Нажми «Подключить».';
const themeIcons = { auto: Monitor, light: Sun, dark: Moon };
const statusIcons = { neutral: Info, warning: Clock3, info: Info, success: CircleCheck, error: CircleAlert };
const entryTime = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

type WidgetAction = 'copy' | 'send';

function StatusPill({ label, tone }: { label: string; tone: StatusTone }) {
  const { styles, tones } = useContext(ThemeContext);
  const { ink, fill } = tones[tone];
  const Icon = statusIcons[tone];
  return (
    <View style={[styles.statusPill, { backgroundColor: fill }]}>
      <Icon size={iconSize.status} color={ink} />
      <Text style={[styles.statusLabel, { color: ink }]}>{label}</Text>
    </View>
  );
}

function AttachmentPreview({ entry, session }: { entry: FileEntry; session: Session | null }) {
  const { colors, styles } = useContext(ThemeContext);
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
      ) : <FileText size={isIOS ? iconSize.object : 23} color={isIOS ? colors.muted : colors.accent} />}
    </View>
  );
}

type SendSource = 'text' | 'media' | 'document';
type FileAction = 'preview' | 'copy' | 'share';
type FileFeedback = { id: string; state: 'download' | 'open' | 'downloadError' | 'actionError'; progress?: number; action: FileAction };

const FeedCard = memo(function FeedCard({ entry, session, copied, transfer, photoVisible, online, reduceMotion, onPress }: {
  entry: Entry;
  session: Session | null;
  copied: boolean;
  transfer?: FileFeedback;
  photoVisible: boolean;
  online: boolean;
  reduceMotion: boolean;
  onPress: (entry: Entry, action?: FileAction) => void;
}) {
  const { colors: { accent, muted, success }, styles } = useContext(ThemeContext);
  const file = entry.kind === 'file';
  const large = isIOS && file && isPhoto(entry);
  const working = transfer?.state === 'download' || transfer?.state === 'open';
  const failed = transfer?.state === 'downloadError' || transfer?.state === 'actionError';
  const caption = transfer?.state === 'download' ? `Загрузка…${transfer.progress ? ` ${transfer.progress}%` : ''}`
    : transfer?.state === 'open' ? 'Файл готов'
    : transfer?.state === 'downloadError' ? 'Не удалось скачать · Повторить'
    : transfer?.state === 'actionError' ? 'Не удалось выполнить действие · Повторить'
    : file ? formatSize(entry.file_size) : undefined;
  const text = file ? entry.file_name : entry.text;
  const timestamp = Date.parse(entry.created_at);
  const metadata = [file ? formatSize(entry.file_size) : '', Number.isFinite(timestamp) ? entryTime.format(timestamp) : '']
    .filter(Boolean).join(' · ');
  const progress = transfer?.state === 'download' ? transfer.progress : undefined;
  const transferTone = failed ? 'error' : transfer?.state === 'open' ? 'success' : 'info';
  return (
    <View style={styles.entry}>
      <View style={styles.entryRow}>
        <Pressable
          style={({ pressed }) => [styles.entryHit, isIOS && !file && styles.textEntryHit, pressed && styles.entryPressed]}
          onPress={() => onPress(entry, failed && transfer ? transfer.action : 'preview')}
          disabled={working}
          accessibilityRole="button"
          accessibilityLabel={isIOS ? [text, metadata, transfer && caption].filter(Boolean).join(', ') : text}
          accessibilityState={{ busy: working, disabled: working }}
          accessibilityHint={failed ? 'Повторяет действие' : file ? 'Открывает предпросмотр файла' : 'Копирует текст'}>
          {large && session ? (
            <PhotoThumbnail key={session.device_id} entry={entry} session={session}
              visible={photoVisible} online={online} reduceMotion={reduceMotion} />
          ) : file ? <AttachmentPreview key={session?.device_id} entry={entry} session={session} /> : isIOS && (
            <View style={styles.entryGlyph}><MessageSquare size={iconSize.object} color={muted} /></View>
          )}
          <View style={styles.entryBody}>
            <Text style={styles.text} numberOfLines={file ? 2 : isIOS ? 3 : 5}>{text}</Text>
            {isIOS ? (
              <View style={styles.entryDetails}>
                {metadata ? <Text style={styles.meta}>{metadata}</Text> : null}
                {transfer && caption && <StatusPill label={caption} tone={transferTone} />}
                {progress !== undefined && (
                  <View style={styles.transferTrack} accessibilityRole="progressbar"
                    accessibilityLabel="Загрузка файла" accessibilityValue={{ min: 0, max: 100, now: progress }}>
                    <View style={[styles.transferBar, { width: `${progress}%` }]} />
                  </View>
                )}
              </View>
            ) : caption && <Text numberOfLines={1} style={[styles.meta, failed && styles.errorText]}>{caption}</Text>}
          </View>
          {!file && (isIOS ? (
            <CopyMark copied={copied} />
          ) : copied ? <Check size={19} color={success} /> : <Copy size={18} color={muted} />)}
        </Pressable>
        {file && (working ? <View style={styles.cardIcon}><ActivityIndicator size="small" color={accent} /></View> : (
          <>
            {isIOS && <Pressable style={({ pressed }) => [styles.copyChip, pressed && styles.modalIconPressed]} accessibilityRole="button"
              accessibilityLabel="Скопировать файл" onPress={() => onPress(entry, 'copy')}>
              <CopyMark copied={copied} />
            </Pressable>}
            <Pressable style={({ pressed }) => [styles.cardIcon, isIOS && pressed && styles.modalIconPressed]} accessibilityRole="button"
              accessibilityLabel="Поделиться файлом или сохранить" onPress={() => onPress(entry, 'share')}>
              <Download size={isIOS ? iconSize.action : 19} color={muted} />
            </Pressable>
          </>
        ))}
      </View>
    </View>
  );
});

function Button({ title, action, disabled = false, secondary = false }: {
  title: string; action: () => void; disabled?: boolean; secondary?: boolean;
}) {
  const { styles } = useContext(ThemeContext);
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={action}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [styles.button, secondary && styles.secondary, disabled && styles.disabled, isIOS && pressed && styles.actionPressed]}
    >
      <Text style={secondary ? styles.secondaryText : styles.buttonText}>{title}</Text>
    </Pressable>
  );
}

function Screen({ theme, setTheme }: { theme: Theme; setTheme: (theme: Theme) => Promise<void> }) {
  const { colors, styles, dark, tones } = useContext(ThemeContext);
  const { accent, muted } = colors;
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState(allHistory);
  const deferredQuery = useDeferredValue(query);
  const historyList = useRef<FlatList<Entry>>(null);
  const [, update] = useReducer((current: number) => current + 1, 0);
  const [server, setServer] = useState(lanHost ? `https://${lanHost}:8787` : '');
  const [code, setCode] = useState('');
  const [serverPin, setServerPin] = useState<string>();
  const [name, setName] = useState(Platform.OS === 'ios' ? 'iPhone' : 'Android');
  const [busy, setBusy] = useState(true);
  const [feedback, setFeedback] = useState('');
  const [autoClipboard, setAutoClipboard] = useState(false);
  const [fileBusy, setFileBusy] = useState(false);
  const [settingsVisible, setSettingsVisible] = useState(false);
  const [photo, setPhoto] = useState<File>();
  const pendingSource = useRef<SendSource | null>(null);
  const [composerVisible, setComposerVisible] = useState(false);
  const [fileOptions, setFileOptions] = useState(false);
  const [copiedId, setCopiedId] = useState<string>();
  const [latestCopied, setLatestCopied] = useState(false);
  const [copyingLatest, setCopyingLatest] = useState(false);
  const [widgetAction, setWidgetAction] = useState<WidgetAction>();
  const [widgetPaste, setWidgetPaste] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const copyInFlight = useRef(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [visiblePreviews, setVisiblePreviews] = useState<Set<string>>(() => new Set());
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: { item: Entry }[] }) => {
    setVisiblePreviews(new Set(viewableItems.flatMap(({ item }) => item.kind === 'file' && isPhoto(item) ? [item.id] : [])));
  }).current;
  const [toast, setToast] = useState<{ label: string; tone: StatusTone }>();
  const [fileFeedback, setFileFeedback] = useState<FileFeedback>();
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const downloading = useRef(false);
  const historyVersion = useRef(0);
  const choosingFile = useRef(false);
  const [manualPairing, setManualPairing] = useState(false);
  const { files: sharedFiles, clear: clearSharedFiles } = useIncomingFiles();
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const scanHandled = useRef(false);

  useEffect(() => {
    if (!isIOS) return;
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (active) setReduceMotion(value);
    }).catch(() => {});
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (isIOS && feedback) AccessibilityInfo.announceForAccessibility(feedback);
  }, [feedback]);

  useEffect(() => {
    sync.onUpdate = update;
    sync.onHistoryReset = () => {
      historyVersion.current++;
      setPhoto(undefined);
      setFileFeedback(undefined);
      try {
        clearReceivedFiles();
      } catch {
        setFeedback('Не удалось очистить временные копии вложений.');
      }
      void CachedImage.clearDiskCache().catch(() => {});
    };
    if (canAutoClipboard) {
      sync.onIncoming = (entry) => void clipboard.receive(entry)
        .catch(() => setFeedback('Не удалось записать полученный текст в буфер.'));
    }
    void sync.load().then(async () => {
      if (canAutoClipboard) {
        const enabled = await SecureStore.getItemAsync(clipboardPreference) === 'on';
        setAutoClipboard(enabled);
        await clipboard.setEnabled(enabled);
      }
      sync.start();
    }).catch((error: unknown) => setFeedback(message(error)))
      .finally(() => setBusy(false));
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        sync.start();
        sync.refresh();
        if (canAutoClipboard) void clipboard.check().catch(() => {});
      } else {
        if (canAutoClipboard) clipboard.resetBaseline();
        sync.stop();
      }
    });
    const clipboardChanges = canAutoClipboard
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
      clearTimeout(copyTimer.current);
      sync.stop();
      sync.onUpdate = () => {};
      sync.onHistoryReset = () => {};
      sync.onIncoming = () => {};
    };
  }, []);

  function showToast(value: string, tone: StatusTone = 'neutral') {
    clearTimeout(toastTimer.current);
    setToast({ label: value, tone });
    toastTimer.current = setTimeout(() => {
      setToast(undefined);
    }, tone === 'error' ? 3500 : 1900);
    AccessibilityInfo.announceForAccessibility(value);
  }

  function showCopied(value: string, entryId?: string) {
    clearTimeout(copyTimer.current);
    setCopiedId(entryId);
    setLatestCopied(entryId === undefined);
    copyTimer.current = setTimeout(() => {
      setCopiedId(undefined);
      setLatestCopied(false);
    }, 1900);
    if (isIOS) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    AccessibilityInfo.announceForAccessibility(value);
  }

  async function copyLatest(fromWidget: boolean) {
    const session = sync.session;
    if (!session || copyInFlight.current) return;
    copyInFlight.current = true;
    setLatestCopied(false);
    setCopyingLatest(true);
    setToast(undefined);
    try {
      const entry = fromWidget ? await sync.latestText(session)
        : sync.cache.entries.find((item) => item.kind === 'text' && item.text.length > 0);
      if (sync.session !== session) return;
      if (entry?.kind !== 'text') {
        showToast('В ленте пока нет текста');
        return;
      }
      await clipboard.copy(entry.text);
      showCopied('Скопировано');
    } catch (error) {
      showToast(fromWidget ? message(error) : 'Не удалось скопировать', 'error');
    } finally {
      copyInFlight.current = false;
      setCopyingLatest(false);
    }
  }

  const openEntry = useRef((entry: Entry, action: FileAction = 'preview') => {
    if (entry.kind === 'text') {
      void clipboard.copy(entry.text).then(() => {
        showCopied('Скопировано', entry.id);
      }).catch(() => showToast('Не удалось скопировать', 'error'));
      return;
    }
    if (!sync.session) return;
    if (downloading.current) {
      showToast('Дождись завершения загрузки', 'info');
      return;
    }
    downloading.current = true;
    const version = historyVersion.current;
    setFileFeedback({ id: entry.id, state: 'download', action });
    let awaitingDownload = true;
    void loadAttachment(
      sync.session, entry,
      (progress) => {
        if (version === historyVersion.current) setFileFeedback({ id: entry.id, state: 'download', progress, action });
      },
    ).then(async (file) => {
      awaitingDownload = false;
      if (version !== historyVersion.current) return;
      setFileFeedback({ id: entry.id, state: 'open', action });
      if (isIOS && action === 'preview' && isPhoto(entry)) {
        setPhoto(file);
      } else {
        await openAttachment(file, action);
      }
      if (action === 'copy') {
        showCopied('Файл скопирован', entry.id);
      }
      setFileFeedback(undefined);
    }).catch(() => {
      if (version === historyVersion.current) setFileFeedback({ id: entry.id, state: awaitingDownload ? 'downloadError' : 'actionError', action });
    })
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
        const { accepted, rejected } = await reserveFiles(files);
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

  function selectSource(source: SendSource) {
    if (pendingSource.current) return;
    pendingSource.current = source;
    setFileOptions(false);
  }

  function onSourceDismiss() {
    const source = pendingSource.current;
    pendingSource.current = null;
    if (source === 'text') setComposerVisible(true);
    else if (source === 'media') choose(choosePhotos);
    else if (source === 'document') choose(chooseDocuments);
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
          || !/^[A-Za-z0-9_-]{24}$/.test(payload.code)
          || (payload.tls_spki_sha256 !== undefined &&
            (!isIOS || typeof payload.tls_spki_sha256 !== 'string'
              || !/^[A-Za-z0-9_-]{43}$/.test(payload.tls_spki_sha256)
              || new URL(payload.url).protocol !== 'https:'))) {
        throw new Error('invalid_qr');
      }
      setServer(payload.url);
      setCode(payload.code);
      setServerPin(payload.tls_spki_sha256);
      setManualPairing(true);
      setFeedback(qrReadyMessage);
    } catch {
      setFeedback('Этот QR-код не подходит. Открой панель Personal Sync и выпусти новый.');
    }
  }

  const latestText = isIOS ? sync.cache.entries.find((entry) => entry.kind === 'text' && entry.text.length > 0) : undefined;
  const connected = sync.connection === 'online';
  const connectionLabel = busy ? 'Подключение…' : !sync.session ? 'Не подключено'
    : ({
      checking: 'Подключение…',
      online: 'Подключено',
      revoked: 'Подключение отозвано',
      error: 'Ошибка синхронизации',
    })[sync.connection];

  const settingsDisabled = fileFeedback?.state === 'download' || fileFeedback?.state === 'open';
  const connectionTone: StatusTone = busy ? 'info' : !sync.session ? 'neutral' : connected ? 'success'
    : sync.connection === 'checking' ? 'info' : 'error';
  const allEntries = sync.cache.entries;
  const deviceId = sync.session?.device_id;
  const entries = useMemo(() => isIOS ? filterHistory(allEntries, deferredQuery, filter) : allEntries,
    [allEntries, deferredQuery, filter]);
  const hasHistoryFilter = Boolean(deferredQuery.trim() || filter.kind !== 'all' || filter.period !== 'all');

  useEffect(() => {
    setQuery('');
    setFilter(allHistory);
  }, [deviceId]);

  useEffect(() => {
    if (isIOS) historyList.current?.scrollToOffset({ offset: 0, animated: false });
  }, [deferredQuery, filter]);
  useEffect(() => {
    if (!isIOS) return;
    let active = true;
    let received = false;
    function receive(url: string | null | undefined) {
      if (url === 'personal-sync://widget/copy') setWidgetAction('copy');
      if (url === 'personal-sync://widget/send') setWidgetAction('send');
    }
    const subscription = Linking.addEventListener('url', ({ url }) => {
      received = true;
      receive(url);
    });
    void Linking.getInitialURL().then((url) => {
      if (active && !received) receive(url);
    }).catch(() => {});
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (busy || !widgetAction) return;
    setWidgetAction(undefined);
    if (!deviceId) {
      setFeedback('Подключи LocalSync, чтобы пользоваться виджетом.');
      return;
    }
    setFeedback('');
    setSettingsVisible(false);
    setFileOptions(false);
    setComposerVisible(false);
    setPhoto(undefined);
    if (widgetAction === 'send') setWidgetPaste(true);
    else {
      setWidgetPaste(false);
      void copyLatest(true);
    }
  }, [busy, deviceId, widgetAction]);

  const notice = toast ?? (feedback ? { label: feedback, tone: 'error' as const } : undefined);
  const NoticeIcon = notice && statusIcons[notice.tone];

  return (
    <SafeAreaView edges={['left', 'right']} style={styles.screen}>
      {isIOS && !photo && <StatusBar barStyle={dark ? 'light-content' : 'dark-content'} />}
      <SafeAreaView edges={['top']} style={styles.headerPanel}>
        <View style={styles.header}>
          <View style={isIOS && styles.headerIdentity}>
            <Text accessibilityRole="header" style={styles.heading}>LocalSync</Text>
            {isIOS ? (
              <View style={styles.statusGroup}>
                <StatusPill label={connectionLabel} tone={connectionTone} />
                {sync.cache.pending.length > 0 && (
                  <StatusPill label={`В очереди: ${sync.cache.pending.length}`} tone="warning" />
                )}
              </View>
            ) : (
              <View style={styles.connection}>
                <View style={[styles.dot, connected && styles.dotConnected]} />
                <Text style={styles.connectionText}>{connectionLabel}
                  {sync.cache.pending.length > 0 ? ` · В очереди: ${sync.cache.pending.length}` : ''}
                </Text>
              </View>
            )}
          </View>
          {(isIOS || sync.session) && (
            <Pressable accessibilityRole="button" accessibilityLabel="Настройки"
              accessibilityState={{ disabled: settingsDisabled }} disabled={settingsDisabled}
              style={({ pressed }) => [styles.settingsButton, isIOS && pressed && styles.modalIconPressed, isIOS && settingsDisabled && styles.disabled]}
              onPress={() => { setFeedback(''); setSettingsVisible(true); }}>
              <Settings size={isIOS ? iconSize.action : 22} color={accent} />
            </Pressable>
          )}
        </View>
      </SafeAreaView>
      {sync.session ? (
        <>
          {sharedFiles.length > 0 && (
            <View style={isIOS ? styles.sharedAction : undefined}>
              <Button title={`Отправить из «Поделиться» · ${sharedFiles.length}`} disabled={fileBusy}
                action={() => choose(async () => sharedFiles, clearSharedFiles)} />
            </View>
          )}
          {isIOS && <HistoryTools query={query} filter={filter}
            onQuery={setQuery} onFilter={setFilter} />}
          <FlatList
            style={styles.feed}
            contentContainerStyle={styles.feedContent}
            ref={historyList}
            keyboardShouldPersistTaps={isIOS ? 'handled' : undefined}
            keyboardDismissMode={isIOS ? 'on-drag' : undefined}
            data={entries}
            initialNumToRender={isIOS ? 6 : undefined}
            windowSize={isIOS ? 5 : undefined}
            onViewableItemsChanged={isIOS ? onViewableItemsChanged : undefined}
            keyExtractor={(item) => item.id}
            ListEmptyComponent={isIOS ? (
              <View style={styles.emptyCard}>
                <View style={styles.entryGlyph}><ClipboardList size={iconSize.object} color={muted} /></View>
                <Text style={styles.sectionTitle}>{hasHistoryFilter ? 'Ничего не найдено' : 'История пока пуста'}</Text>
                <Text style={styles.description}>{hasHistoryFilter
                  ? 'Измени запрос или сбрось фильтры.'
                  : 'Отправь запись с этого или другого подключённого устройства.'}</Text>
                {hasHistoryFilter && <Button title="Очистить поиск и фильтры" secondary action={() => {
                  setQuery('');
                  setFilter(allHistory);
                }} />}
              </View>
            ) : <Text style={styles.status}>История пока пуста</Text>}
            maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 24 }}
            refreshing={false}
            onRefresh={() => sync.refresh()}
            ListHeaderComponent={sync.cache.pending.some((item) => item.error) ? (
              <View>{sync.cache.pending.filter((item) => item.error).map((item) => (
                <View key={item.id} style={[styles.actions, isIOS && styles.errorPanel]}>
                  <Text style={isIOS ? styles.errorNotice : styles.error}>{item.error}</Text>
                  <Button title="Убрать из очереди" secondary action={() => action(() => sync.dismissFailed(item.id))} />
                </View>
              ))}</View>
            ) : undefined}
            renderItem={({ item }) => (
              <FeedCard entry={item} session={sync.session} copied={copiedId === item.id}
                photoVisible={visiblePreviews.has(item.id)} online={connected} reduceMotion={reduceMotion}
                transfer={fileFeedback?.id === item.id ? fileFeedback : undefined} onPress={openEntry} />
            )}
          />
          <SafeAreaView edges={['bottom']} style={styles.dock}>
            {notice && (
              <View pointerEvents="none" style={[styles.notice, isIOS && { backgroundColor: tones[notice.tone].fill }]} accessibilityLiveRegion="polite">
                {isIOS && NoticeIcon && <NoticeIcon size={iconSize.action}
                  color={tones[notice.tone].ink} />}
                <Text style={[styles.noticeText, isIOS && { color: tones[notice.tone].ink }]}>{notice.label}</Text>
              </View>
            )}
            {!isIOS && fileOptions && (
              <View style={styles.attachmentOptions}>
                <Pressable style={styles.fileOption} accessibilityRole="button" onPress={() => choose(chooseDocuments)}>
                  <FileText size={19} color={accent} /><Text style={styles.secondaryText}>Файлы</Text>
                </Pressable>
                <Pressable style={styles.fileOption} accessibilityRole="button" onPress={() => choose(choosePhotos)}>
                  <Images size={19} color={accent} /><Text style={styles.secondaryText}>Фото и видео</Text>
                </Pressable>
              </View>
            )}
            {isIOS ? (
              <View style={[styles.primaryActions, styles.dockSurface]}>
                <CopyLatestButton canCopy={!!latestText} copied={latestCopied} working={copyingLatest}
                  onPress={() => void copyLatest(false)} />
                <Pressable accessibilityRole="button" accessibilityLabel="Отправить новое"
                  accessibilityState={{ expanded: fileOptions, disabled: fileBusy }}
                  disabled={fileBusy} onPress={() => setFileOptions(true)}
                  style={({ pressed }) => [styles.addButton, pressed && styles.modalIconPressed, fileBusy && styles.disabled]}>
                  {fileBusy ? <ActivityIndicator size="small" color={accent} /> : <Upload size={iconSize.action} color={accent} />}
                </Pressable>
              </View>
            ) : (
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
            )}
          </SafeAreaView>
          {isIOS && (
            <Modal visible={fileOptions} transparent animationType={reduceMotion ? 'none' : 'fade'} onDismiss={onSourceDismiss}
              onRequestClose={() => setFileOptions(false)}>
              <SafeAreaProvider>
                <View style={styles.sourceOverlay}>
                  <Pressable accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                    style={StyleSheet.absoluteFill} onPress={() => setFileOptions(false)} />
                  <SafeAreaView edges={['bottom', 'left', 'right']} style={styles.sourcePanel} accessibilityViewIsModal>
                    <View style={styles.sourceHeader}>
                      <Text accessibilityRole="header" style={styles.sheetHeading}>Что отправить?</Text>
                      <CloseButton label="Закрыть выбор вложения" onPress={() => setFileOptions(false)} />
                    </View>
                    <ScrollView bounces={false} style={styles.sourceChoices}>
                      {([
                        { value: 'text', label: 'Текст', Icon: Type, hint: 'Открывает редактор текста' },
                        { value: 'media', label: 'Фото и видео', Icon: Images, hint: 'Открывает медиатеку' },
                        { value: 'document', label: 'Документ', Icon: FolderOpen, hint: 'Открывает приложение «Файлы»' },
                      ] as const).map(({ value, label, Icon, hint }, index) => (
                        <Pressable key={value} accessibilityRole="button" accessibilityHint={hint} onPress={() => selectSource(value)}
                          style={({ pressed }) => [styles.sourceRow, index > 0 && styles.sourceSeparator, pressed && styles.entryPressed]}>
                          <View style={styles.settingIcon}><Icon size={iconSize.object} color={accent} /></View>
                          <Text style={styles.settingsLabel}>{label}</Text>
                          <ChevronRight size={iconSize.inline} color={muted} />
                        </Pressable>
                      ))}
                    </ScrollView>
                  </SafeAreaView>
                </View>
              </SafeAreaProvider>
            </Modal>
          )}
          {isIOS && (
            <TextComposer visible={composerVisible} reduceMotion={reduceMotion} close={() => setComposerVisible(false)}
              send={(text) => sync.send(text)} />
          )}
          {isIOS && widgetPaste && (
            <WidgetPaste reduceMotion={reduceMotion} close={() => setWidgetPaste(false)} send={async (text) => {
              if (!sync.session) throw new Error('Missing LocalSync session');
              await sync.send(text);
            }} />
          )}
          {photo && (
            <PhotoViewer file={photo} reduceMotion={reduceMotion} close={() => setPhoto(undefined)}
              onFallbackError={() => showToast('Не удалось открыть изображение', 'error')} />
          )}
        </>
      ) : (
        <SafeAreaView edges={['bottom']} style={styles.feed}>
          {scanning ? (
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
            <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets={isIOS}
              contentContainerStyle={isIOS ? styles.formContent : undefined}>
              <View style={isIOS ? styles.formPanel : styles.actions}>
                {isIOS && <Text accessibilityRole="header" style={styles.sectionTitle}>Подключить устройство</Text>}
                <Text style={styles.status}>Для подключения открой QR-код на сервере.</Text>
                <Button title="Сканировать QR" secondary={isIOS && manualPairing} disabled={busy} action={() => void openScanner()} />
                {!manualPairing ? <Button title="Ввести код вручную" secondary action={() => setManualPairing(true)} /> : (
                  <>
                    <View style={isIOS ? styles.field : undefined}>
                      {isIOS && <Text style={styles.fieldLabel}>Адрес сервера</Text>}
                      <TextInput style={styles.input} accessibilityLabel="Адрес сервера" placeholderTextColor={muted}
                        placeholder="https://сервер" autoCapitalize="none" autoCorrect={false} keyboardType="url" value={server}
                        onChangeText={(value) => { setServer(value); setServerPin(undefined); }} />
                    </View>
                    <View style={isIOS ? styles.field : undefined}>
                      {isIOS && <Text style={styles.fieldLabel}>Код подключения</Text>}
                      <TextInput style={styles.input} accessibilityLabel="Код подключения" placeholderTextColor={muted}
                        placeholder="Код подключения" autoCapitalize="none" autoCorrect={false} value={code} onChangeText={setCode} />
                    </View>
                    <View style={isIOS ? styles.field : undefined}>
                      {isIOS && <Text style={styles.fieldLabel}>Имя устройства</Text>}
                      <TextInput style={styles.input} accessibilityLabel="Имя устройства" placeholderTextColor={muted}
                        placeholder="Имя устройства" value={name} onChangeText={setName} />
                    </View>
                    <Button title="Подключить" disabled={busy || !server.trim() || !code.trim() || !name.trim()} action={() => action(async () => {
                      setBusy(true);
                      try {
                        await setServerTrust(server.trim(), serverPin ?? null);
                        await sync.pair(server, code, name, Platform.OS === 'ios' ? 'ios' : 'android', serverPin);
                        setCode('');
                        sync.start();
                      } catch (error) {
                        await setServerTrust(null, null);
                        setFeedback(error instanceof TypeError ? 'Проверь адрес сервера и подключение.' : message(error));
                      } finally {
                        setBusy(false);
                      }
                    })} />
                  </>
                )}
                {feedback ? isIOS && feedback === qrReadyMessage ? (
                  <StatusPill label={feedback} tone="info" />
                ) : <Text style={isIOS ? [styles.errorPanel, styles.errorNotice] : styles.error}>{feedback}</Text> : null}
              </View>
            </ScrollView>
          )}
        </SafeAreaView>
      )}
      <Modal visible={settingsVisible} animationType={reduceMotion ? 'none' : 'slide'}
        presentationStyle="fullScreen" onRequestClose={() => setSettingsVisible(false)}>
        <SafeAreaProvider>
          <SafeAreaView style={styles.settingsSheet}>
            <View style={styles.settingsHeader}>
              <Text accessibilityRole="header" style={styles.sheetHeading}>Настройки</Text>
              {isIOS ? (
                <CloseButton label="Закрыть настройки" onPress={() => setSettingsVisible(false)} />
              ) : <NativeButton title="Готово" color={accent} onPress={() => setSettingsVisible(false)} />}
            </View>
            <ScrollView contentContainerStyle={styles.settingsContent} alwaysBounceVertical={false}>
              {!!feedback && <Text style={isIOS ? [styles.errorPanel, styles.errorNotice] : styles.error}>{feedback}</Text>}
              {!isIOS && !connected && !!sync.status && <Text style={styles.errorText}>{sync.status}</Text>}
              {isIOS && (
                <View>
                  <Text accessibilityRole="header" style={styles.settingsSection}>Внешний вид</Text>
                  <View style={styles.settingsCard}>
                    {themes.map(({ value, title }, index) => {
                      const Icon = themeIcons[value];
                      return (
                        <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: theme === value }}
                          onPress={() => action(() => setTheme(value))}
                          style={({ pressed }) => [styles.settingsRow, index > 0 && styles.settingsSeparator, pressed && styles.settingsPressed]}>
                          <View style={styles.settingIcon}><Icon size={iconSize.action} color={accent} /></View>
                          <Text style={styles.settingsLabel}>{title}</Text>
                          {theme === value && <Check size={iconSize.action} color={accent} />}
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              )}
              {canAutoClipboard && (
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
                  <Text style={styles.settingsDescription}>Буфер синхронизируется, пока приложение открыто.</Text>
                </View>
              )}
              {sync.session && (
                <View>
                  {isIOS && <Text accessibilityRole="header" style={styles.settingsSection}>Подключение</Text>}
                  <View style={styles.settingsCard}>
                    {isIOS && (
                      <View style={styles.settingsRow}>
                        <Text style={styles.settingsLabel}>Сервер</Text>
                        <Text selectable style={styles.settingsValue}>{sync.session.url}</Text>
                      </View>
                    )}
                    <Pressable accessibilityRole="button"
                      style={({ pressed }) => [styles.settingsRow, isIOS && styles.settingsSeparator, pressed && styles.settingsPressed]}
                      onPress={() => action(async () => {
                        await sync.disconnect();
                        setSettingsVisible(false);
                      })}>
                      <View style={styles.settingIcon}>
                        <LogOut size={iconSize.action} color={isIOS ? colors.error : muted} />
                      </View>
                      <Text style={[styles.settingsLabel, styles.settingsError]}>Выйти из подключения</Text>
                    </Pressable>
                  </View>
                  {isIOS && !connected && !!sync.status && <Text style={styles.settingsFootnote}>{sync.status}</Text>}
                  {isIOS && !shareSessionReady && (
                    <Text style={styles.settingsFootnote}>Подпись iOS не дала меню «Поделиться» доступ к подключению.</Text>
                  )}
                </View>
              )}
            </ScrollView>
          </SafeAreaView>
        </SafeAreaProvider>
      </Modal>
    </SafeAreaView>
  );
}

export default function App() {
  const scheme = useColorScheme();
  const [theme, setTheme] = useState<Theme>('auto');
  const themeChanged = useRef(false);
  const themeSave = useRef(Promise.resolve());

  useEffect(() => {
    if (!isIOS) return;
    let mounted = true;
    void SecureStore.getItemAsync(themePreference).then((value) => {
      if (!mounted || themeChanged.current || (value !== 'dark' && value !== 'light')) return;
      setTheme(value);
      Appearance.setColorScheme(value);
    }).catch(() => {});
    return () => { mounted = false; };
  }, []);

  function changeTheme(value: Theme) {
    themeChanged.current = true;
    setTheme(value);
    Appearance.setColorScheme(value);
    const save = themeSave.current.then(() => SecureStore.setItemAsync(themePreference, value));
    themeSave.current = save.catch(() => {});
    return save;
  }

  const dark = isIOS && (theme === 'dark' || (theme === 'auto' && scheme === 'dark'));
  return (
    <SafeAreaProvider>
      <ThemeContext.Provider value={dark ? darkTheme : lightTheme}>
        <Screen theme={theme} setTheme={changeTheme} />
      </ThemeContext.Provider>
    </SafeAreaProvider>
  );
}
