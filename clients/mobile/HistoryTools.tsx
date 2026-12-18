import { useContext, useState } from 'react';
import { Keyboard, Pressable, Text, TextInput, View } from 'react-native';
import { CalendarDays, Search, X } from 'lucide-react-native';
import { historyKinds, historyPeriods, type HistoryFilter } from './history';
import { iconSize, ThemeContext } from './theme';

const periodBadge = { all: '', day: '24 ч', week: '7 д' };

export function HistoryTools({ query, filter, resultCount, onQuery, onFilter }: {
  query: string;
  filter: HistoryFilter;
  resultCount: number;
  onQuery: (query: string) => void;
  onFilter: (filter: HistoryFilter) => void;
}) {
  const { colors, styles } = useContext(ThemeContext);
  const [periodsOpen, setPeriodsOpen] = useState(false);
  const restricted = Boolean(query.trim() || filter.kind !== 'all' || filter.period !== 'all');
  const currentPeriod = historyPeriods.find(({ value }) => value === filter.period)?.label;
  const periodActive = filter.period !== 'all';

  return (
    <View style={styles.feedTools}>
      <View style={styles.historyHeading}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>История</Text>
        {restricted && <Text style={styles.meta}>Найдено: {resultCount}</Text>}
      </View>
      <View style={styles.historySearch}>
        <Search size={iconSize.inline} color={colors.muted} />
        <TextInput accessibilityLabel="Поиск по истории" autoCapitalize="none" autoCorrect={false}
          returnKeyType="search" placeholder="Текст или имя файла" placeholderTextColor={colors.muted}
          value={query} onChangeText={onQuery} onFocus={() => setPeriodsOpen(false)} style={styles.historyInput} />
        {query.length > 0 && (
          <Pressable accessibilityRole="button" accessibilityLabel="Очистить поиск" onPress={() => onQuery('')}
            style={({ pressed }) => [styles.searchClear, pressed && styles.modalIconPressed]}>
            <X size={iconSize.inline} color={colors.muted} />
          </Pressable>
        )}
      </View>

      <View style={styles.historyToolbar}>
        <View style={[styles.historySegments, styles.historyKinds]} accessibilityRole="radiogroup" accessibilityLabel="Тип записи">
          {historyKinds.map(({ value, label }) => (
            <HistorySegment key={value} label={label} selected={value === filter.kind}
              onPress={() => onFilter({ ...filter, kind: value })} />
          ))}
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={`Период: ${currentPeriod}`}
          accessibilityState={{ expanded: periodsOpen }}
          onPress={() => {
            if (!periodsOpen) Keyboard.dismiss();
            setPeriodsOpen(!periodsOpen);
          }}
          style={({ pressed }) => [styles.historyPeriodButton, (periodActive || periodsOpen) && styles.attachSelected, pressed && styles.modalIconPressed]}>
          <CalendarDays size={iconSize.action} color={colors.text} />
          {periodActive && <Text style={styles.historyPeriodLabel}>{periodBadge[filter.period]}</Text>}
        </Pressable>
      </View>

      {periodsOpen && (
        <View style={styles.historySegments} accessibilityRole="radiogroup" accessibilityLabel="Период">
          {historyPeriods.map(({ value, label }) => (
            <HistorySegment key={value} label={label} selected={value === filter.period}
              onPress={() => {
                onFilter({ ...filter, period: value });
                setPeriodsOpen(false);
              }} />
          ))}
        </View>
      )}
    </View>
  );
}

function HistorySegment({ label, selected, onPress }: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ checked: selected }}
      hitSlop={{ top: 2, bottom: 2 }} onPress={onPress}
      style={({ pressed }) => [styles.historySegment, selected && styles.historySegmentSelected, pressed && styles.modalIconPressed]}>
      <Text style={[styles.historySegmentLabel, selected && styles.historySegmentLabelSelected]}>{label}</Text>
    </Pressable>
  );
}
