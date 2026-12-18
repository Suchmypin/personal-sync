import { useContext } from 'react';
import { Pressable } from 'react-native';
import { X } from 'lucide-react-native';
import { iconSize, ThemeContext } from './theme';

export function CloseButton({ label, onPress, disabled = false, media = false }: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  media?: boolean;
}) {
  const { colors, styles } = useContext(ThemeContext);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
      disabled={disabled} onPress={onPress}
      style={({ pressed }) => [media ? styles.mediaIcon : styles.modalIcon, pressed && (media ? styles.mediaIconPressed : styles.modalIconPressed), disabled && styles.disabled]}>
      <X size={iconSize.action} color={media ? '#ffffff' : colors.text} />
    </Pressable>
  );
}
