import { useContext, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Modal, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import { CloseButton } from './CloseButton';
import { exceedsTextLimit } from './TextComposer';
import { metrics, ThemeContext } from './theme';

export function WidgetPaste({ close, send, reduceMotion }: {
  close: () => void;
  send: (text: string) => Promise<void>;
  reduceMotion: boolean;
}) {
  const { colors, styles } = useContext(ThemeContext);
  const [hasText, setHasText] = useState<boolean>();
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    let check = 0;
    function update() {
      const current = ++check;
      void Clipboard.hasStringAsync().then((available) => {
        if (current === check) setHasText(available);
      }).catch(() => {});
    }
    update();
    const clipboard = Clipboard.addClipboardListener(update);
    const app = AppState.addEventListener('change', (state) => { if (state === 'active') update(); });
    return () => {
      check++;
      clipboard.remove();
      app.remove();
    };
  }, []);

  async function submit(text: string) {
    if (inFlight.current) return;
    if (!text || exceedsTextLimit(text)) {
      setError(text ? 'Текст превышает 256 КиБ.' : 'В буфере нет текста.');
      return;
    }
    inFlight.current = true;
    setSending(true);
    setError('');
    try {
      await send(text);
      close();
    } catch {
      setError('Не удалось добавить текст в очередь.');
      inFlight.current = false;
      setSending(false);
    }
  }

  return (
    <Modal animationType={reduceMotion ? 'none' : 'slide'} presentationStyle="pageSheet"
      onRequestClose={() => { if (!inFlight.current) close(); }}>
      <SafeAreaProvider>
        <SafeAreaView style={styles.screen}>
          <View style={styles.settingsHeader}>
            <Text accessibilityRole="header" style={styles.sheetHeading}>Из буфера</Text>
            <CloseButton label="Закрыть" onPress={close} disabled={sending} />
          </View>
          <View style={styles.formContent}>
            <View style={styles.formPanel}>
              <Text style={styles.description}>{hasText === false
                ? 'В буфере нет текста.'
                : 'Нажми «Вставить», чтобы отправить текст из буфера в LocalSync.'}</Text>
              {error ? <Text style={[styles.errorPanel, styles.errorNotice]}>{error}</Text> : null}
              {sending ? <ActivityIndicator color={colors.accent} /> : (
                <Clipboard.ClipboardPasteButton
                  acceptedContentTypes={['plain-text']}
                  backgroundColor={colors.primary}
                  foregroundColor={colors.onPrimary}
                  cornerStyle="fixed"
                  style={{ height: metrics.target, width: '100%' }}
                  onPress={(value) => { if (value.type === 'text') void submit(value.text); }}
                />
              )}
            </View>
          </View>
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}
