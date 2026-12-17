import { useContext, useEffect, useRef } from 'react';
import { Animated, Easing, Pressable, StyleSheet, View } from 'react-native';
import { Check, Copy } from 'lucide-react-native';
import { ThemeContext } from './theme';

function useCopyProgress(copied: boolean, reduceMotion: boolean) {
  const progress = useRef(new Animated.Value(copied ? 1 : 0)).current;
  useEffect(() => {
    const target = copied ? 1 : 0;
    if (reduceMotion) {
      progress.setValue(target);
      return;
    }
    const change = Animated.timing(progress, {
      toValue: target,
      duration: copied ? 180 : 240,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    });
    change.start();
    return () => change.stop();
  }, [copied, progress, reduceMotion]);
  return progress;
}

function CopyGlyph({ progress, size, tint, success }: {
  progress: Animated.Value; size: number; tint: string; success: string;
}) {
  const normal = progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });
  return (
    <View style={{ width: size, height: size }} accessible={false}>
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: normal }]}>
        <Copy size={size} color={tint} />
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: progress }]}>
        <Check size={size} color={success} />
      </Animated.View>
    </View>
  );
}

export function CopyMark({ copied, reduceMotion }: { copied: boolean; reduceMotion: boolean }) {
  const { colors, styles } = useContext(ThemeContext);
  const progress = useCopyProgress(copied, reduceMotion);
  const backgroundColor = progress.interpolate({
    inputRange: [0, 1], outputRange: [colors.control, colors.copySuccessFill],
  });
  return (
    <Animated.View style={[styles.cardIcon, styles.copyChip, { backgroundColor }]}>
      <CopyGlyph progress={progress} size={22} tint={colors.accent} success={colors.copySuccess} />
    </Animated.View>
  );
}

export function CopyLatestButton({ canCopy, copied, reduceMotion, onPress }: {
  canCopy: boolean; copied: boolean; reduceMotion: boolean; onPress: () => void;
}) {
  const { colors, styles } = useContext(ThemeContext);
  const progress = useCopyProgress(copied, reduceMotion);
  const scale = useRef(new Animated.Value(1)).current;
  const backgroundColor = progress.interpolate({
    inputRange: [0, 1], outputRange: [colors.primary, colors.copySuccessFill],
  });
  const color = progress.interpolate({
    inputRange: [0, 1], outputRange: ['#fff', colors.copySuccess],
  });

  function pressFeedback(pressed: boolean) {
    if (reduceMotion) return;
    Animated.spring(scale, {
      toValue: pressed ? 0.975 : 1,
      stiffness: 330,
      damping: 24,
      mass: 0.75,
      useNativeDriver: true,
    }).start();
  }

  return (
    <Pressable
      style={styles.copyLatestTouch}
      accessibilityRole="button"
      accessibilityState={{ disabled: !canCopy }}
      accessibilityHint={canCopy ? undefined : 'В ленте пока нет текста'}
      disabled={!canCopy}
      onPress={onPress}
      onPressIn={() => pressFeedback(true)}
      onPressOut={() => pressFeedback(false)}
    >
      <Animated.View style={[styles.copyLatestTouch, { transform: [{ scale: reduceMotion ? 1 : scale }] }]}>
        <Animated.View style={[styles.copyLatest, { backgroundColor: canCopy ? backgroundColor : colors.control }]}>
          <CopyGlyph progress={progress} size={23} tint={canCopy ? '#fff' : colors.muted} success={colors.copySuccess} />
          <Animated.Text style={[styles.copyLatestLabel, { color: canCopy ? color : colors.muted }]}>
            {copied ? 'Скопировано' : 'Скопировать последнее'}
          </Animated.Text>
        </Animated.View>
      </Animated.View>
    </Pressable>
  );
}
