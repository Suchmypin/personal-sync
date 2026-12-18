import { useContext, useState } from 'react';
import { Keyboard, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { ListFilter, Search, X } from 'lucide-react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { allHistory, historyKinds, historyPeriods, type HistoryFilter } from './history';
import { iconSize, ThemeContext } from './theme';

export function HistoryTools({ query, filter, resultCount, reduceMotion, onQuery, onFilter }: {
  query: string;
  filter: HistoryFilter;
  resultCount: number;
  reduceMotion: boolean;
  onQuery: (query: string) => void;
  onFilter: (filter: HistoryFilter) => void;
}) {
  const { colors, styles } = useContext(ThemeContext);
  const [draft, setDraft] = useState<HistoryFilter>();
  const active = Number(filter.kind !== 'all') + Number(filter.period !== 'all');
  const restricted = Boolean(query.trim() || active);

  function openFilters() {
    Keyboard.dismiss();
    setDraft(filter);
  }

  return (
    <View style={styles.feedTools}>
      <View style={styles.historyHeading}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>История</Text>
        {restricted && <Text style={styles.meta}>Найдено: {resultCount}</Text>}
      </View>
      <View style={styles.historyToolbar}>
        <View style={styles.historySearch}>
          <Search size={iconSize.inline} color={colors.muted} />
          <TextInput accessibilityLabel="Поиск по истории" autoCapitalize="none" autoCorrect={false}
            returnKeyType="search" placeholder="Текст или имя файла" placeholderTextColor={colors.muted}
            value={query} onChangeText={onQuery} style={styles.historyInput} />
          {query.length > 0 && (
            <Pressable accessibilityRole="button" accessibilityLabel="Очистить поиск" onPress={() => onQuery('')}
              style={({ pressed }) => [styles.searchClear, pressed && styles.modalIconPressed]}>
              <X size={iconSize.inline} color={colors.muted} />
            </Pressable>
          )}
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={active ? `Фильтры. Активных: ${active}` : 'Фильтры'}
          accessibilityState={{ expanded: Boolean(draft) }} onPress={openFilters}
          style={({ pressed }) => [styles.historyFilterButton, active > 0 && styles.attachSelected, pressed && styles.modalIconPressed]}>
          <ListFilter size={iconSize.object} color={colors.text} />
          {active > 0 && <Text style={styles.historyCount}>{active}</Text>}
        </Pressable>
      </View>
      {active > 0 && (
        <View style={styles.filterChoices}>
          {filter.kind !== 'all' && (
            <FilterChip label={historyKinds.find(({ value }) => value === filter.kind)?.label ?? ''}
              onPress={() => onFilter({ ...filter, kind: 'all' })} removable />
          )}
          {filter.period !== 'all' && (
            <FilterChip label={historyPeriods.find(({ value }) => value === filter.period)?.label ?? ''}
              onPress={() => onFilter({ ...filter, period: 'all' })} removable />
          )}
        </View>
      )}
      <Modal visible={Boolean(draft)} transparent animationType={reduceMotion ? 'none' : 'fade'}
        onRequestClose={() => setDraft(undefined)}>
        <SafeAreaProvider>
          <View style={styles.sourceOverlay}>
            <Pressable accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
              style={StyleSheet.absoluteFill} onPress={() => setDraft(undefined)} />
            <SafeAreaView edges={['bottom', 'left', 'right']} style={styles.sourcePanel} accessibilityViewIsModal>
              <View style={styles.sourceHeader}>
                <Text accessibilityRole="header" style={styles.sourceTitle}>Фильтры</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Закрыть фильтры" onPress={() => setDraft(undefined)}
                  style={({ pressed }) => [styles.modalIcon, pressed && styles.modalIconPressed]}>
                  <X size={iconSize.action} color={colors.text} />
                </Pressable>
              </View>
              {draft && (
                <>
                  <ScrollView bounces={false} style={styles.sourceChoices} contentContainerStyle={styles.filterGroups}>
                    <View style={styles.field} accessibilityRole="radiogroup" accessibilityLabel="Тип записи">
                      <Text accessibilityRole="header" style={styles.fieldLabel}>Тип записи</Text>
                      <View style={styles.filterChoices}>
                        {historyKinds.map(({ value, label }) => (
                          <FilterChip key={value} label={label} selected={value === draft.kind}
                            onPress={() => setDraft({ ...draft, kind: value })} />
                        ))}
                      </View>
                    </View>
                    <View style={styles.field} accessibilityRole="radiogroup" accessibilityLabel="Период">
                      <Text accessibilityRole="header" style={styles.fieldLabel}>Период</Text>
                      <View style={styles.filterChoices}>
                        {historyPeriods.map(({ value, label }) => (
                          <FilterChip key={value} label={label} selected={value === draft.period}
                            onPress={() => setDraft({ ...draft, period: value })} />
                        ))}
                      </View>
                    </View>
                  </ScrollView>
                  <View style={styles.filterFooter}>
                    <Pressable accessibilityRole="button" onPress={() => setDraft(allHistory)}
                      style={({ pressed }) => [styles.button, styles.secondary, pressed && styles.copyLatestPressed]}>
                      <Text style={styles.secondaryText}>Сбросить</Text>
                    </Pressable>
                    <Pressable accessibilityRole="button"
                      onPress={() => { onFilter(draft); setDraft(undefined); }}
                      style={({ pressed }) => [styles.button, styles.filterApply, pressed && styles.copyLatestPressed]}>
                      <Text style={styles.buttonText}>Применить</Text>
                    </Pressable>
                  </View>
                </>
              )}
            </SafeAreaView>
          </View>
        </SafeAreaProvider>
      </Modal>
    </View>
  );
}

function FilterChip({ label, selected = false, removable = false, onPress }: {
  label: string;
  selected?: boolean;
  removable?: boolean;
  onPress: () => void;
}) {
  const { colors, styles } = useContext(ThemeContext);
  return (
    <Pressable accessibilityRole={removable ? 'button' : 'radio'}
      accessibilityLabel={removable ? `Убрать фильтр «${label}»` : label}
      accessibilityState={removable ? undefined : { checked: selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.filterChip, selected && styles.filterChipSelected, pressed && styles.copyLatestPressed]}>
      <Text style={[styles.filterChipLabel, selected && styles.filterChipLabelSelected]}>{label}</Text>
      {removable && <X size={iconSize.status} color={colors.muted} />}
    </Pressable>
  );
}
