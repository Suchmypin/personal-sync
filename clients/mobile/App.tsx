import { memo, useContext, useEffect, useReducer, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Appearance, AppState, Button as NativeButton, FlatList, Image, Modal, Platform, Pressable, ScrollView, StatusBar, StyleSheet, Switch, Text, TextInput, useColorScheme, View } from 'react-native';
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
import { Check, ClipboardPlus, Copy, Download, FileText, FolderOpen, Images, LogOut, Paperclip, Plus, Settings, Type } from 'lucide-react-native';
import { formatSize, makeStorage, message, Sync, type Entry, type FileEntry, type Session } from '../../shared/sync';
import { ClipboardSync } from '../../shared/clipboard';
import { chooseDocuments, choosePhotos, clearReceivedFiles, loadAttachment, localFiles, openAttachment, reserveFiles, setServerTrust } from './files';
import { useIncomingFiles } from './incomingFiles';
import { publishShareSession } from './shareSession';
import { isPhoto, PhotoThumbnail, PhotoViewer } from './photos';
import { TextComposer } from './TextComposer';
import { CopyLatestButton, CopyMark } from './CopyControls';
import { darkTheme, lightTheme, themePreference, themes, ThemeContext, type Theme } from './theme';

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
  async (text) => { await Clipboard.setStringAsync(text); },
  (text) => sync.send(text),
  () => canAutoClipboard && AppState.currentState === 'active' && !!sync.session,
  {
    activeDevice: () => canAutoClipboard && AppState.currentState === 'active' ? sync.session?.device_id ?? null : null,
    lastApplied: (device) => SecureStore.getItemAsync(`last-clipboard-${device}`),
    markApplied: (device, id) => SecureStore.setItemAsync(`last-clipboard-${device}`, id),
  },
);
const clipboardPreference = 'personal-sync-auto-clipboard';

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
      ) : <FileText size={23} color={colors.accent} />}
    </View>
  );
}

type SendSource = 'text' | 'media' | 'document';
type FileAction = 'preview' | 'copy' | 'share';
type FileFeedback = { id: string; state: 'download' | 'open' | 'error'; progress?: number; action: FileAction };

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
  const caption = transfer?.state === 'download' ? `Загрузка…${transfer.progress ? ` ${transfer.progress}%` : ''}`
    : transfer?.state === 'open' ? 'Файл готов'
    : transfer?.state === 'error' ? 'Сбой · Повторить'
    : file ? formatSize(entry.file_size) : undefined;
  const text = file ? entry.file_name : entry.text;
  return (
    <View style={styles.entry}>
      {large && session && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Открыть фото ${entry.file_name}`}
          accessibilityState={{ busy: working, disabled: working }}
          disabled={working}
          onPress={() => onPress(entry, 'preview')}
          style={({ pressed }) => pressed && styles.photoPressed}
        >
          <PhotoThumbnail key={session.device_id} entry={entry} session={session}
            visible={photoVisible} online={online} reduceMotion={reduceMotion} />
        </Pressable>
      )}
      <View style={styles.entryRow}>
        <Pressable
          style={({ pressed }) => [styles.entryHit, pressed && styles.entryPressed]}
          onPress={() => onPress(entry, transfer?.state === 'error' ? transfer.action : 'preview')}
          disabled={working}
          accessibilityRole="button"
          accessibilityLabel={text}
          accessibilityState={{ busy: working, disabled: working }}
          accessibilityHint={file ? 'Открывает предпросмотр файла' : 'Копирует текст'}>
          {file && !large && <AttachmentPreview key={session?.device_id} entry={entry} session={session} />}
          <View style={styles.entryBody}>
            <Text style={styles.text} numberOfLines={file ? 2 : 5}>{text}</Text>
            {caption && <Text numberOfLines={1} style={[styles.meta, transfer?.state === 'error' && styles.errorText]}>{caption}</Text>}
          </View>
          {!file && (isIOS ? (
            <CopyMark copied={copied} reduceMotion={reduceMotion} />
          ) : copied ? <Check size={19} color={success} /> : <Copy size={18} color={muted} />)}
        </Pressable>
        {file && (working ? <View style={styles.cardIcon}><ActivityIndicator size="small" color={accent} /></View> : (
          <>
            {isIOS && <Pressable style={({ pressed }) => [styles.copyChip, pressed && styles.copyLatestPressed]} accessibilityRole="button"
              accessibilityLabel="Скопировать файл" onPress={() => onPress(entry, 'copy')}>
              <CopyMark copied={copied} reduceMotion={reduceMotion} />
            </Pressable>}
            <Pressable style={styles.cardIcon} accessibilityRole="button"
              accessibilityLabel="Поделиться файлом или сохранить" onPress={() => onPress(entry, 'share')}>
              <Download size={19} color={muted} />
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
      style={[styles.button, secondary && styles.secondary, disabled && styles.disabled]}
    >
      <Text style={secondary ? styles.secondaryText : styles.buttonText}>{title}</Text>
    </Pressable>
  );
}

function Screen({ theme, setTheme }: { theme: Theme; setTheme: (theme: Theme) => Promise<void> }) {
  const { colors: { accent, muted }, styles, dark } = useContext(ThemeContext);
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
  const [reduceMotion, setReduceMotion] = useState(false);
  const [visiblePreviews, setVisiblePreviews] = useState<Set<string>>(() => new Set());
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: { item: Entry }[] }) => {
    setVisiblePreviews(new Set(viewableItems.flatMap(({ item }) => item.kind === 'file' && isPhoto(item) ? [item.id] : [])));
  }).current;
  const [toast, setToast] = useState('');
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
      sync.stop();
      sync.onUpdate = () => {};
      sync.onHistoryReset = () => {};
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

  function showCopied(id: string, value: string) {
    setCopiedId(id);
    if (isIOS) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    showToast(value);
  }

  const openEntry = useRef((entry: Entry, action: FileAction = 'preview') => {
    if (entry.kind === 'text') {
      void clipboard.copy(entry.text).then(() => {
        showCopied(entry.id, 'Скопировано');
      }).catch(() => showToast('Не удалось скопировать'));
      return;
    }
    if (!sync.session) return;
    if (downloading.current) {
      showToast('Дождись завершения загрузки');
      return;
    }
    downloading.current = true;
    const version = historyVersion.current;
    setFileFeedback({ id: entry.id, state: 'download', action });
    void loadAttachment(
      sync.session, entry,
      (progress) => {
        if (version === historyVersion.current) setFileFeedback({ id: entry.id, state: 'download', progress, action });
      },
    ).then(async (file) => {
      if (version !== historyVersion.current) return;
      setFileFeedback({ id: entry.id, state: 'open', action });
      if (isIOS && action === 'preview' && isPhoto(entry)) {
        setPhoto(file);
      } else {
        await openAttachment(file, action);
      }
      if (action === 'copy') {
        showCopied(entry.id, 'Файл скопирован');
      }
      setFileFeedback(undefined);
    }).catch(() => {
      if (version === historyVersion.current) setFileFeedback({ id: entry.id, state: 'error', action });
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
      setFeedback('Адрес и код заполнены. Нажми «Подключить».');
    } catch {
      setFeedback('Этот QR-код не подходит. Открой панель Personal Sync и выпусти новый.');
    }
  }

  const latestText = isIOS ? sync.cache.entries.find((entry) => entry.kind === 'text' && entry.text.length > 0) : undefined;
  const latestCopied = !!latestText && latestText.id === copiedId;
  const connected = sync.connection === 'online';
  const connectionLabel = busy ? 'Подключение…' : !sync.session ? 'Не подключено'
    : ({
      checking: 'Подключение…',
      online: 'Подключено',
      revoked: 'Подключение отозвано',
      error: 'Ошибка синхронизации',
    })[sync.connection];

  return (
    <SafeAreaView edges={['left', 'right']} style={styles.screen}>
      {isIOS && !photo && <StatusBar barStyle={dark ? 'light-content' : 'dark-content'} />}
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
        {(isIOS || sync.session) && (
          <Pressable accessibilityRole="button" accessibilityLabel="Настройки"
            disabled={!!fileFeedback && fileFeedback.state !== 'error'} style={styles.settingsButton} onPress={() => { setFeedback(''); setSettingsVisible(true); }}>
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
            initialNumToRender={isIOS ? 6 : undefined}
            windowSize={isIOS ? 5 : undefined}
            onViewableItemsChanged={isIOS ? onViewableItemsChanged : undefined}
            keyExtractor={(item) => item.id}
            ItemSeparatorComponent={isIOS ? () => <View style={styles.feedSeparator} /> : undefined}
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
                photoVisible={visiblePreviews.has(item.id)} online={connected} reduceMotion={reduceMotion}
                transfer={fileFeedback?.id === item.id ? fileFeedback : undefined} onPress={openEntry} />
            )}
          />
          <SafeAreaView edges={['bottom']} style={[styles.dock, isIOS && styles.dockGap]}>
            {!!(toast || feedback) && (
              <View pointerEvents="none" style={styles.notice} accessibilityLiveRegion="polite">
                <Text style={styles.noticeText}>{toast || feedback}</Text>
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
              <View style={styles.primaryActions}>
                <CopyLatestButton canCopy={!!latestText} copied={latestCopied} reduceMotion={reduceMotion}
                  onPress={() => { if (latestText) openEntry(latestText); }} />
                <Pressable accessibilityRole="button" accessibilityLabel="Добавить"
                  accessibilityState={{ expanded: fileOptions, disabled: fileBusy }}
                  disabled={fileBusy} onPress={() => setFileOptions(true)}
                  style={({ pressed }) => [styles.addButton, pressed && styles.attachSelected, fileBusy && styles.disabled]}>
                  {fileBusy ? <ActivityIndicator size="small" color={accent} /> : <Plus size={27} color={accent} />}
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
            <Modal visible={fileOptions} transparent animationType="fade" onDismiss={onSourceDismiss}
              onRequestClose={() => setFileOptions(false)}>
              <SafeAreaProvider>
                <View style={styles.sourceOverlay}>
                  <Pressable accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                    style={StyleSheet.absoluteFill} onPress={() => setFileOptions(false)} />
                  <SafeAreaView edges={['bottom', 'left', 'right']} style={styles.sourcePanel} accessibilityViewIsModal>
                    <View style={styles.sourceHeader}>
                      <Text accessibilityRole="header" style={styles.sourceTitle}>Что отправить?</Text>
                      <NativeButton title="Отмена" color={accent} onPress={() => setFileOptions(false)} />
                    </View>
                    <Pressable accessibilityRole="button" onPress={() => selectSource('text')}
                      style={({ pressed }) => [styles.sourceRow, pressed && styles.entryPressed]}>
                      <Type size={22} color={accent} /><Text style={styles.settingsLabel}>Текст</Text>
                    </Pressable>
                    <Pressable accessibilityRole="button" accessibilityHint="Открывает фото и видео" onPress={() => selectSource('media')}
                      style={({ pressed }) => [styles.sourceRow, styles.sourceSeparator, pressed && styles.entryPressed]}>
                      <Images size={22} color={accent} /><Text style={styles.settingsLabel}>Медиа</Text>
                    </Pressable>
                    <Pressable accessibilityRole="button" accessibilityHint="Открывает приложение «Файлы»" onPress={() => selectSource('document')}
                      style={({ pressed }) => [styles.sourceRow, styles.sourceSeparator, pressed && styles.entryPressed]}>
                      <FolderOpen size={22} color={accent} /><Text style={styles.settingsLabel}>Документ</Text>
                    </Pressable>
                  </SafeAreaView>
                </View>
              </SafeAreaProvider>
            </Modal>
          )}
          {isIOS && (
            <TextComposer visible={composerVisible} close={() => setComposerVisible(false)}
              send={(text) => sync.send(text)} />
          )}
          {photo && (
            <PhotoViewer file={photo} close={() => setPhoto(undefined)}
              onFallbackError={() => showToast('Не удалось открыть изображение')} />
          )}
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
          <TextInput style={styles.input} placeholderTextColor={muted} placeholder="https://сервер" autoCapitalize="none" autoCorrect={false} keyboardType="url" value={server} onChangeText={(value) => {
            setServer(value);
            setServerPin(undefined);
          }} />
          <TextInput style={styles.input} placeholderTextColor={muted} placeholder="Код подключения" autoCapitalize="none" autoCorrect={false} value={code} onChangeText={setCode} />
          <TextInput style={styles.input} placeholderTextColor={muted} placeholder="Имя устройства" value={name} onChangeText={setName} />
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
          </>}
          {feedback ? <Text style={styles.error}>{feedback}</Text> : null}
        </View>
      )}
      <Modal visible={settingsVisible} animationType="slide"
        presentationStyle="fullScreen" onRequestClose={() => setSettingsVisible(false)}>
        <SafeAreaProvider>
          <SafeAreaView style={styles.settingsSheet}>
            <View style={styles.settingsHeader}>
              <Text accessibilityRole="header" style={styles.sheetHeading}>Настройки</Text>
              <NativeButton title="Готово" color={accent} onPress={() => setSettingsVisible(false)} />
            </View>
            <ScrollView contentContainerStyle={styles.settingsContent} alwaysBounceVertical={false}>
              {!!feedback && <Text style={styles.error}>{feedback}</Text>}
              {!isIOS && !connected && !!sync.status && <Text style={styles.errorText}>{sync.status}</Text>}
              {isIOS && (
                <View>
                  <Text accessibilityRole="header" style={styles.settingsSection}>Внешний вид</Text>
                  <View style={styles.settingsCard}>
                    {themes.map(({ value, title }, index) => (
                      <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: theme === value }}
                        onPress={() => action(() => setTheme(value))}
                        style={({ pressed }) => [styles.settingsRow, index > 0 && styles.settingsSeparator, pressed && styles.settingsPressed]}>
                        <Text style={styles.settingsLabel}>{title}</Text>
                        {theme === value && <Check size={20} color={accent} />}
                      </Pressable>
                    ))}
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
                      {!isIOS && <View style={styles.settingIcon}><LogOut size={18} color={muted} /></View>}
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
