import { useContext, useEffect, useState } from 'react';
import { AppState, ActivityIndicator, KeyboardAvoidingView, Modal, Pressable, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import { Upload } from 'lucide-react-native';
import { iconSize, metrics, ThemeContext } from './theme';
import { CloseButton } from './CloseButton';

const maxTextBytes = 256 * 1024;

function exceedsTextLimit(text: string) {
  let bytes = 0;
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    if (bytes > maxTextBytes) return true;
  }
  return false;
}

export function TextComposer({ visible, reduceMotion, close, send }: {
  visible: boolean;
  reduceMotion: boolean;
  close: () => void;
  send: (text: string) => Promise<void>;
}) {
  const { colors, styles } = useContext(ThemeContext);
  const [text, setText] = useState('');
  const [feedback, setFeedback] = useState('');
  const [sending, setSending] = useState(false);
  const [hasClipboardText, setHasClipboardText] = useState(false);
  const oversize = exceedsTextLimit(text);
  const shouldPaste = !sending && text.length === 0 && hasClipboardText && Clipboard.isPasteButtonAvailable;
  const canSend = !sending && !oversize && text.trim().length > 0;

  useEffect(() => {
    if (!visible) return;
    let active = true;
    let check = 0;
    setHasClipboardText(false);
    function updateAvailability() {
      const current = ++check;
      void Clipboard.hasStringAsync().then((hasText) => {
        if (active && current === check) setHasClipboardText(hasText);
      }).catch(() => {
        if (active && current === check) setHasClipboardText(false);
      });
    }
    updateAvailability();
    const clipboard = Clipboard.addClipboardListener(updateAvailability);
    const app = AppState.addEventListener('change', (state) => {
      if (state === 'active') updateAvailability();
    });
    return () => {
      active = false;
      clipboard.remove();
      app.remove();
    };
  }, [visible]);

  async function submit() {
    setFeedback('');
    setSending(true);
    try {
      await send(text);
      setText('');
      close();
    } catch {
      setFeedback('Не удалось добавить текст в очередь. Можно повторить.');
    } finally {
      setSending(false);
    }
  }

  return (
    <Modal visible={visible} animationType={reduceMotion ? 'none' : 'slide'} presentationStyle="fullScreen"
      onRequestClose={() => { if (!sending) close(); }}>
      <SafeAreaProvider>
        <SafeAreaView style={styles.screen}>
          <View style={styles.settingsHeader}>
            <Text accessibilityRole="header" style={styles.sheetHeading}>Новый текст</Text>
            <CloseButton label="Закрыть редактор" onPress={close} disabled={sending} />
          </View>
          <KeyboardAvoidingView behavior="padding" style={styles.composerContent}>
            <TextInput autoFocus multiline accessibilityLabel="Текст сообщения" editable={!sending}
              placeholder="Введите или вставьте текст" placeholderTextColor={colors.muted}
              value={text} style={[styles.input, styles.composerInput]} onChangeText={(value) => {
                setText(value);
                if (feedback) setFeedback('');
              }} />
            {(oversize || !!feedback) && (
              <Text style={[styles.errorPanel, styles.errorNotice]} accessibilityLiveRegion="polite">
                {oversize ? 'Текст превышает 256 КиБ.' : feedback}
              </Text>
            )}
            <View style={styles.composerActions}>
              {shouldPaste ? (
                <Clipboard.ClipboardPasteButton
                  acceptedContentTypes={['plain-text']}
                  backgroundColor={colors.primary}
                  foregroundColor={colors.onPrimary}
                  cornerStyle="fixed"
                  style={{ flex: 1, height: metrics.target }}
                  onPress={(value) => {
                    if (value.type !== 'text' || !value.text) return;
                    setText((draft) => draft || value.text);
                    setFeedback('');
                  }}
                />
              ) : (
                <Pressable accessibilityRole="button" accessibilityState={{ disabled: !canSend, busy: sending }}
                  disabled={!canSend} onPress={() => void submit()}
                  style={({ pressed }) => [styles.composerSend, !canSend && styles.disabled, pressed && styles.actionPressed]}>
                  {sending ? <ActivityIndicator size="small" color={colors.onPrimary} />
                    : <Upload size={iconSize.action} color={colors.onPrimary} />}
                  <Text style={styles.buttonText}>{sending ? 'Добавляем…' : 'Отправить'}</Text>
                </Pressable>
              )}
            </View>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}
