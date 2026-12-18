import { useContext } from 'react';
import { Pressable, Text, View } from 'react-native';
import { CircleCheck, Copy } from 'lucide-react-native';
import { iconSize, ThemeContext } from './theme';

export function CopyMark({ copied }: { copied: boolean }) {
  const { colors, styles } = useContext(ThemeContext);
  return (
    <View style={[styles.cardIcon, styles.copyChip, copied && { backgroundColor: colors.copySuccessFill }]}>
      {copied ? <CircleCheck size={iconSize.action} color={colors.copySuccess} /> : <Copy size={iconSize.action} color={colors.muted} />}
    </View>
  );
}

export function CopyLatestButton({ canCopy, copied, onPress }: {
  canCopy: boolean; copied: boolean; onPress: () => void;
}) {
  const { colors, styles } = useContext(ThemeContext);
  const backgroundColor = copied ? colors.copySuccessFill : canCopy ? colors.primary : colors.control;
  const color = copied ? colors.copySuccess : canCopy ? colors.onPrimary : colors.muted;
  return (
    <Pressable
      style={({ pressed }) => [styles.copyLatest, { backgroundColor }, pressed && styles.copyLatestPressed]}
      accessibilityRole="button"
      accessibilityState={{ disabled: !canCopy }}
      accessibilityHint={canCopy ? undefined : 'В ленте пока нет текста'}
      disabled={!canCopy}
      onPress={onPress}
    >
      {copied ? <CircleCheck size={iconSize.action} color={color} /> : <Copy size={iconSize.action} color={color} />}
      <Text style={[styles.copyLatestLabel, { color }]}>{copied ? 'Скопировано' : 'Копировать последнее'}</Text>
    </Pressable>
  );
}
