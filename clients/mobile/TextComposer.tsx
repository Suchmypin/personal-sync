import { useContext, useState } from 'react';
import { Button, KeyboardAvoidingView, Modal, Pressable, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import { ThemeContext } from './theme';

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

export function TextComposer({ visible, close, send }: {
  visible: boolean;
  close: () => void;
  send: (text: string) => Promise<void>;
}) {
  const { colors, styles } = useContext(ThemeContext);
  const [text, setText] = useState('');
  const [feedback, setFeedback] = useState('');
  const [sending, setSending] = useState(false);
  const oversize = exceedsTextLimit(text);
  const canSend = !sending && !oversize && text.trim().length > 0;

  async function paste() {
    setFeedback('');
    try {
      const pasted = await Clipboard.getStringAsync();
      if (pasted) setText((draft) => draft || pasted);
      else setFeedback('В буфере нет текста');
    } catch {
      setFeedback('Не удалось прочитать буфер');
    }
  }

  async function submit() {
    if (!canSend) return;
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
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen"
      onRequestClose={() => { if (!sending) close(); }}>
      <SafeAreaProvider>
        <SafeAreaView style={styles.screen}>
          <View style={styles.settingsHeader}>
            <Text accessibilityRole="header" style={styles.sheetHeading}>Новый текст</Text>
            <Button title="Закрыть" color={colors.accent} onPress={close} disabled={sending} />
          </View>
          <KeyboardAvoidingView behavior="padding" style={styles.composerContent}>
            <TextInput autoFocus multiline accessibilityLabel="Текст сообщения" editable={!sending}
              placeholder="Введите или вставьте текст" placeholderTextColor={colors.muted}
              value={text} style={[styles.input, styles.composerInput]} onChangeText={(value) => {
                setText(value);
                if (feedback) setFeedback('');
              }} />
            {(oversize || !!feedback) && (
              <Text style={styles.errorText} accessibilityLiveRegion="polite">
                {oversize ? 'Текст превышает 256 КиБ.' : feedback}
              </Text>
            )}
            <View style={styles.composerActions}>
              {!text && (
                <Pressable accessibilityRole="button" style={[styles.button, styles.secondary]} onPress={() => void paste()}>
                  <Text style={styles.secondaryText}>Вставить</Text>
                </Pressable>
              )}
              <Pressable accessibilityRole="button" accessibilityState={{ disabled: !canSend, busy: sending }}
                disabled={!canSend} onPress={() => void submit()}
                style={[styles.composerSend, !canSend && styles.disabled]}>
                <Text style={styles.buttonText}>{sending ? 'Добавляем…' : 'Отправить'}</Text>
              </Pressable>
            </View>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}
