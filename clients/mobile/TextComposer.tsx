import { useContext, useEffect, useState } from 'react';
import { AppState, ActivityIndicator, KeyboardAvoidingView, Modal, Pressable, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import { ArrowUp, ClipboardPaste, X } from 'lucide-react-native';
import { iconSize, ThemeContext } from './theme';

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
  const [operation, setOperation] = useState<'pasting' | 'sending'>();
  const [hasClipboardText, setHasClipboardText] = useState(false);
  const oversize = exceedsTextLimit(text);
  const shouldPaste = text.length === 0 && hasClipboardText;
  const canAct = !operation && (shouldPaste || (!oversize && text.trim().length > 0));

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

  async function paste() {
    setFeedback('');
    setOperation('pasting');
    try {
      const pasted = await Clipboard.getStringAsync();
      if (pasted) setText((draft) => draft || pasted);
      else setFeedback('Не удалось вставить текст из буфера');
    } catch {
      setFeedback('Не удалось вставить текст из буфера');
    } finally {
      setOperation(undefined);
    }
  }

  async function submit() {
    setFeedback('');
    setOperation('sending');
    try {
      await send(text);
      setText('');
      close();
    } catch {
      setFeedback('Не удалось добавить текст в очередь. Можно повторить.');
    } finally {
      setOperation(undefined);
    }
  }

  return (
    <Modal visible={visible} animationType={reduceMotion ? 'none' : 'slide'} presentationStyle="fullScreen"
      onRequestClose={() => { if (!operation) close(); }}>
      <SafeAreaProvider>
        <SafeAreaView style={styles.screen}>
          <View style={styles.settingsHeader}>
            <Text accessibilityRole="header" style={styles.sheetHeading}>Новый текст</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Закрыть редактор"
              accessibilityState={{ disabled: !!operation }} disabled={!!operation} onPress={close}
              style={({ pressed }) => [styles.modalIcon, pressed && styles.modalIconPressed, operation && styles.disabled]}>
              <X size={iconSize.action} color={colors.accent} />
            </Pressable>
          </View>
          <KeyboardAvoidingView behavior="padding" style={styles.composerContent}>
            <TextInput autoFocus multiline accessibilityLabel="Текст сообщения" editable={operation !== 'sending'}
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
              <Pressable accessibilityRole="button" accessibilityState={{ disabled: !canAct, busy: !!operation }}
                disabled={!canAct} onPress={() => void (shouldPaste ? paste() : submit())}
                style={({ pressed }) => [styles.composerSend, !canAct && styles.disabled, pressed && styles.copyLatestPressed]}>
                {operation ? <ActivityIndicator size="small" color={colors.onPrimary} /> : shouldPaste
                  ? <ClipboardPaste size={iconSize.action} color={colors.onPrimary} />
                  : <ArrowUp size={iconSize.action} color={colors.onPrimary} />}
                <Text style={styles.buttonText}>{operation === 'sending' ? 'Добавляем…' : operation === 'pasting' ? 'Вставляем…' : shouldPaste ? 'Вставить' : 'Отправить'}</Text>
              </Pressable>
            </View>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}
