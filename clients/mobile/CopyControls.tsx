import { useContext } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Check, Copy } from 'lucide-react-native';
import { ThemeContext } from './theme';

export function CopyMark({ copied }: { copied: boolean }) {
  const { colors, styles } = useContext(ThemeContext);
  return (
    <View style={[styles.cardIcon, styles.copyChip, copied && { backgroundColor: colors.copySuccessFill }]}>
      {copied ? <Check size={18} color={colors.copySuccess} /> : <Copy size={18} color={colors.muted} />}
    </View>
  );
}

export function CopyLatestButton({ canCopy, copied, onPress }: {
  canCopy: boolean; copied: boolean; onPress: () => void;
}) {
  const { colors, styles } = useContext(ThemeContext);
  const backgroundColor = copied ? colors.copySuccessFill : canCopy ? colors.primary : colors.control;
  const color = copied ? colors.copySuccess : canCopy ? '#fff' : colors.muted;
  return (
    <Pressable
      style={({ pressed }) => [styles.copyLatest, { backgroundColor }, pressed && styles.copyLatestPressed]}
      accessibilityRole="button"
      accessibilityState={{ disabled: !canCopy }}
      accessibilityHint={canCopy ? undefined : 'В ленте пока нет текста'}
      disabled={!canCopy}
      onPress={onPress}
    >
      {copied ? <Check size={18} color={color} /> : <Copy size={18} color={color} />}
      <Text style={[styles.copyLatestLabel, { color }]}>{copied ? 'Скопировано' : 'Копировать последнее'}</Text>
    </Pressable>
  );
}
