import { useEffect, useReducer, useRef, useState } from 'react';
import { AppState, FlatList, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import * as SQLite from 'expo-sqlite';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { fetch } from 'expo/fetch';
import { makeStorage, message, Sync } from '../../shared/sync';

const secretKey = 'personal-sync-session';
const lanHost = Platform.OS === 'ios' ? process.env.EXPO_PUBLIC_PERSONAL_SYNC_LAN_HOST : undefined;
let database: Promise<SQLite.SQLiteDatabase> | undefined;
function db() {
  database ??= SQLite.openDatabaseAsync('personal-sync.db').then(async (connection) => {
    await connection.execAsync('CREATE TABLE IF NOT EXISTS cache (device TEXT PRIMARY KEY, payload TEXT NOT NULL)');
    return connection;
  });
  return database;
}

const sync = new Sync(makeStorage(
  () => SecureStore.getItemAsync(secretKey),
  (value) => value === null ? SecureStore.deleteItemAsync(secretKey) : SecureStore.setItemAsync(secretKey, value),
  async (key) => (await (await db()).getFirstAsync<{ payload: string }>(
    'SELECT payload FROM cache WHERE device = ?', key,
  ))?.payload ?? null,
  async (key, value) => {
    await (await db()).runAsync('INSERT OR REPLACE INTO cache VALUES (?, ?)', key, value);
  },
), fetch as ConstructorParameters<typeof Sync>[1], Crypto.randomUUID, lanHost);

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
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const scanHandled = useRef(false);

  useEffect(() => {
    sync.onUpdate = update;
    void sync.load().then(() => sync.start()).catch((error: unknown) => setFeedback(message(error)))
      .finally(() => setBusy(false));
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') sync.start();
      else sync.stop();
    });
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') sync.refresh();
    }, 15_000);
    return () => {
      subscription.remove();
      clearInterval(timer);
      sync.stop();
      sync.onUpdate = () => {};
    };
  }, []);

  function action(work: () => Promise<void>) {
    setFeedback('');
    void work().catch((error: unknown) => setFeedback(message(error)));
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
      setFeedback('Адрес и код заполнены. Нажми «Подключить».');
    } catch {
      setFeedback('Этот QR-код не подходит. Открой панель Personal Sync и выпусти новый.');
    }
  }

  return (
    <SafeAreaView style={styles.screen}>
      <Text style={styles.heading}>Хранилище</Text>
      {sync.session ? (
        <>
          <Text style={styles.status} accessibilityLiveRegion="polite">
            {feedback || sync.status}{sync.cache.pending.length ? ` · В очереди: ${sync.cache.pending.length}` : ''}
          </Text>
          <View style={styles.actions}>
            {Platform.OS === 'ios' && Clipboard.isPasteButtonAvailable ? (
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
            ) : (
              <Button title="Отправить из буфера" action={() => action(async () => {
                const text = await Clipboard.getStringAsync();
                if (text) await sync.send(text);
                else setFeedback('Буфер пуст');
              })} />
            )}
            <Button title="Скопировать полученное" secondary disabled={!sync.latest} action={() => action(async () => {
              if (sync.latest) await Clipboard.setStringAsync(sync.latest.text);
              setFeedback('Скопировано');
            })} />
          </View>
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
                await Clipboard.setStringAsync(item.text);
                setFeedback('Скопировано');
              })} accessibilityHint="Копирует текст">
                <Text style={styles.meta}>{item.source_device_id === sync.session?.device_id ? 'Отправлено' : 'Получено'}</Text>
                <Text style={styles.text} numberOfLines={6}>{item.text}</Text>
              </Pressable>
            )}
          />
          <Button title="Выйти из подключения" secondary action={() => action(() => sync.disconnect())} />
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
          <Text style={styles.status}>Подключи устройство по одноразовому коду.</Text>
          <Button title="Сканировать QR" secondary disabled={busy} action={() => void openScanner()} />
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
});
