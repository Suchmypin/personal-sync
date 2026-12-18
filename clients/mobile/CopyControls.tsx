import { useContext } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { Check, Copy } from 'lucide-react-native';
import { iconSize, ThemeContext } from './theme';

export function CopyMark({ copied }: { copied: boolean }) {
  const { colors, styles } = useContext(ThemeContext);
  const Icon = copied ? Check : Copy;
  return (
    <View style={[styles.cardIcon, copied && { backgroundColor: colors.copySuccessFill }]}>
      <Icon size={iconSize.action} color={copied ? colors.copySuccess : colors.muted} />
    </View>
  );
}

export function CopyLatestButton({ canCopy, copied, working, onPress }: {
  canCopy: boolean; copied: boolean; working: boolean; onPress: () => void;
}) {
  const { colors, styles } = useContext(ThemeContext);
  const active = canCopy || working;
  const backgroundColor = copied ? colors.copySuccessFill : active ? colors.primary : colors.control;
  const color = copied ? colors.copySuccess : active ? colors.onPrimary : colors.muted;
  const Icon = copied ? Check : Copy;
  return (
    <Pressable
      style={({ pressed }) => [styles.copyLatest, { backgroundColor }, pressed && styles.actionPressed]}
      accessibilityRole="button"
      accessibilityState={{ disabled: !canCopy || working, busy: working }}
      disabled={!canCopy || working}
      onPress={onPress}
    >
      {working ? <ActivityIndicator size="small" color={color} /> : <Icon size={iconSize.action} color={color} />}
      <Text style={[styles.copyLatestLabel, { color }]}>{working ? 'Получаем текст…' : copied ? 'Скопировано' : 'Копировать последнее'}</Text>
    </Pressable>
  );
}
