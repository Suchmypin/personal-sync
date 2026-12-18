import { useContext, useState } from 'react';
import { Keyboard, Pressable, Text, TextInput, View } from 'react-native';
import { ListFilter, Search, X } from 'lucide-react-native';
import { historyKinds, historyPeriods, type HistoryFilter } from './history';
import { iconSize, ThemeContext } from './theme';

export function HistoryTools({ query, filter, onQuery, onFilter }: {
  query: string;
  filter: HistoryFilter;
  onQuery: (query: string) => void;
  onFilter: (filter: HistoryFilter) => void;
}) {
  const { colors, styles } = useContext(ThemeContext);
  const [expanded, setExpanded] = useState(false);
  const activeCount = Number(filter.kind !== 'all') + Number(filter.period !== 'all');

  return (
    <View style={styles.feedTools}>
      <View style={styles.historyToolbar}>
        <View style={styles.historySearch}>
          <Search size={iconSize.inline} color={colors.muted} />
          <TextInput accessibilityLabel="Поиск по истории" autoCapitalize="none" autoCorrect={false}
            returnKeyType="search" placeholder="Текст или имя файла" placeholderTextColor={colors.muted}
            value={query} onChangeText={onQuery} onFocus={() => setExpanded(false)} style={styles.historyInput} />
          {query.length > 0 && (
            <Pressable accessibilityRole="button" accessibilityLabel="Очистить поиск" onPress={() => onQuery('')}
              style={({ pressed }) => [styles.searchClear, pressed && styles.modalIconPressed]}>
              <X size={iconSize.inline} color={colors.muted} />
            </Pressable>
          )}
        </View>
        <Pressable accessibilityRole="button"
          accessibilityLabel={activeCount ? `Фильтры. Активных: ${activeCount}` : 'Фильтры'}
          accessibilityState={{ expanded }}
          onPress={() => {
            if (!expanded) Keyboard.dismiss();
            setExpanded(!expanded);
          }}
          style={({ pressed }) => [styles.historyFilterButton, (activeCount > 0 || expanded) && styles.attachSelected, pressed && styles.modalIconPressed]}>
          <ListFilter size={iconSize.action} color={colors.text} />
          {activeCount > 0 && <Text style={styles.historyFilterCount}>{activeCount}</Text>}
        </Pressable>
      </View>
      {expanded && (
        <View style={styles.historyFilterPanel}>
          <View style={styles.historySegments} accessibilityRole="radiogroup" accessibilityLabel="Тип записи">
            {historyKinds.map(({ value, label }) => (
              <HistorySegment key={value} label={label} selected={value === filter.kind}
                onPress={() => onFilter({ ...filter, kind: value })} />
            ))}
          </View>
          <View style={styles.historySegments} accessibilityRole="radiogroup" accessibilityLabel="Период">
            {historyPeriods.map(({ value, label }) => (
              <HistorySegment key={value} label={label} selected={value === filter.period}
                onPress={() => onFilter({ ...filter, period: value })} />
            ))}
          </View>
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
