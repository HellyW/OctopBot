import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { ChevronLeft, Trash2 } from '@/platform/icons';

import { PressableScale } from '@/components/PressableScale';
import {
  applyMiniAppAction,
  miniAppInitialState,
  renderMiniAppTemplate,
  type MiniApp,
  type MiniAppAction,
  type MiniAppComponent,
  type MiniAppState,
} from '@/core/space-miniapp';
import { haptics } from '@/platform/haptics';
import { radius, typeScale, useTheme } from '@/theme';

/**
 * Native renderer for Octop MiniApp spaces (alpha.83): the host owns
 * the page stack, tab bar, feedback and design tokens; the package only
 * declares pages/components/actions. No WebView, no expert code.
 */
export function SpaceMiniAppView({
  app,
  initialState,
  onStateChange,
  onNavState,
  navBackSignal,
}: {
  app: MiniApp;
  initialState: unknown;
  onStateChange: (state: MiniAppState) => void;
  onNavState?: (nav: { depth: number; title: string }) => void;
  navBackSignal?: number;
}) {
  const { tokens } = useTheme();
  const [state, setState] = useState<MiniAppState>(() => miniAppInitialState(app, initialState));
  const [stack, setStack] = useState<string[]>([app.home]);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pageId = stack[stack.length - 1];
  const page = useMemo(
    () => app.pages.find(p => p.id === pageId) ?? app.pages[0],
    [app, pageId],
  );

  useEffect(() => {
    onNavState?.({ depth: stack.length, title: page.title });
  }, [stack.length, page.title, onNavState]);

  const goBack = useCallback(() => {
    setStack(prev => (prev.length > 1 ? prev.slice(0, -1) : prev));
  }, []);
  const lastBackSignal = useRef(navBackSignal ?? 0);
  useEffect(() => {
    if (navBackSignal !== undefined && navBackSignal !== lastBackSignal.current) {
      lastBackSignal.current = navBackSignal;
      goBack();
    }
  }, [navBackSignal, goBack]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2200);
  }, []);

  const runAction = useCallback(
    (action: MiniAppAction, item?: Record<string, string | number | boolean>) => {
      const result = applyMiniAppAction(state, action, item);
      if (result.changed) {
        setState(result.state);
        onStateChange(result.state);
      }
      if (result.nav?.kind === 'navigate' && result.nav.page) {
        haptics.selection();
        setStack(prev => [...prev, result.nav!.page!]);
      } else if (result.nav?.kind === 'switchTab' && result.nav.page) {
        haptics.selection();
        setStack([result.nav.page]);
      } else if (result.nav?.kind === 'back') {
        goBack();
      }
      if (result.toast) {
        haptics.notify('success');
        showToast(result.toast);
      }
      if (result.modal) {
        Alert.alert(result.modal.title, result.modal.message ?? '');
      }
    },
    [state, onStateChange, goBack, showToast],
  );

  const setField = useCallback(
    (field: string, value: string | boolean) => {
      setState(prev => {
        const next = { ...prev, data: { ...prev.data, [field]: value } };
        onStateChange(next);
        return next;
      });
    },
    [onStateChange],
  );

  const renderComponent = (
    component: MiniAppComponent,
    key: string,
  ): React.ReactNode => {
    const tpl = (text: string) => renderMiniAppTemplate(text, state);
    switch (component.type) {
      case 'header':
        return (
          <View key={key} style={styles.header}>
            {component.eyebrow ? (
              <Text style={[styles.eyebrow, { color: tokens.accent }]}>{tpl(component.eyebrow)}</Text>
            ) : null}
            <Text style={[styles.title, { color: tokens.textPrimary }]}>{tpl(component.title)}</Text>
            {component.subtitle ? (
              <Text style={[styles.subtitle, { color: tokens.textSecondary }]}>
                {tpl(component.subtitle)}
              </Text>
            ) : null}
          </View>
        );
      case 'sectionTitle':
        return (
          <Text key={key} style={[styles.sectionTitle, { color: tokens.textPrimary }]}>
            {tpl(component.text)}
          </Text>
        );
      case 'text':
        return (
          <Text
            key={key}
            style={[styles.body, { color: component.muted ? tokens.textSecondary : tokens.textPrimary }]}
          >
            {tpl(component.text)}
          </Text>
        );
      case 'statRow':
        return (
          <View key={key} style={styles.statRow}>
            {component.stats.map((stat, i) => (
              <View
                key={i}
                style={[styles.stat, { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle }]}
              >
                <Text style={[styles.statValue, { color: tokens.textPrimary }]}>{tpl(stat.value)}</Text>
                <Text style={[styles.statLabel, { color: tokens.textSecondary }]}>{stat.label}</Text>
              </View>
            ))}
          </View>
        );
      case 'card':
        return (
          <View
            key={key}
            style={[styles.card, { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle }]}
          >
            {component.children.map((child, i) => renderComponent(child, `${key}-${i}`))}
          </View>
        );
      case 'list': {
        const rows = state.records[component.collection] ?? [];
        if (rows.length === 0) {
          return (
            <View key={key} style={styles.empty}>
              <Text style={[styles.body, { color: tokens.textSecondary }]}>{component.empty}</Text>
            </View>
          );
        }
        return (
          <View
            key={key}
            style={[styles.card, styles.listCard, { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle }]}
          >
            {rows.map((row, i) => {
              const title = renderMiniAppTemplate(component.itemTitle, state, row);
              const done = component.toggleField ? row[component.toggleField] === true : false;
              return (
                <View
                  key={String(row.id ?? i)}
                  style={[
                    styles.listRow,
                    i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: tokens.borderSubtle },
                  ]}
                >
                  <PressableScale
                    style={styles.listMain}
                    accessibilityRole="button"
                    accessibilityLabel={title}
                    onPress={() => {
                      if (component.toggleField) {
                        runAction(
                          { type: 'toggleRecord', collection: component.collection, field: component.toggleField },
                          row,
                        );
                      } else if (component.action) {
                        runAction(component.action, row);
                      }
                    }}
                  >
                    {component.toggleField ? (
                      <View
                        style={[
                          styles.check,
                          {
                            borderColor: tokens.borderSubtle,
                            backgroundColor: done ? tokens.accent : tokens.surface,
                          },
                        ]}
                      >
                        {done ? <Text style={[styles.checkMark, { color: tokens.textInverse }]}>✓</Text> : null}
                      </View>
                    ) : null}
                    <View style={styles.listText}>
                      <Text
                        style={[
                          styles.body,
                          { color: tokens.textPrimary },
                          done && styles.doneText,
                        ]}
                        numberOfLines={1}
                      >
                        {title}
                      </Text>
                      {component.itemSubtitle ? (
                        <Text style={[styles.footnote, { color: tokens.textSecondary }]} numberOfLines={1}>
                          {renderMiniAppTemplate(component.itemSubtitle, state, row)}
                        </Text>
                      ) : null}
                    </View>
                    {component.itemValue ? (
                      <Text style={[styles.body, { color: tokens.textPrimary }]}>
                        {renderMiniAppTemplate(component.itemValue, state, row)}
                      </Text>
                    ) : null}
                    {component.action && !component.toggleField ? (
                      <ChevronLeft
                        size={18}
                        color={tokens.textTertiary}
                        style={styles.chevron}
                      />
                    ) : null}
                  </PressableScale>
                  {component.deletable ? (
                    <PressableScale
                      style={styles.deleteButton}
                      accessibilityRole="button"
                      accessibilityLabel={title}
                      onPress={() =>
                        runAction({ type: 'deleteRecord', collection: component.collection }, row)
                      }
                    >
                      <Trash2 size={18} color={tokens.danger} />
                    </PressableScale>
                  ) : null}
                </View>
              );
            })}
          </View>
        );
      }
      case 'cell':
        return (
          <PressableScale
            key={key}
            accessibilityRole="button"
            accessibilityLabel={tpl(component.title)}
            onPress={() => component.action && runAction(component.action)}
            style={[styles.cell, { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle }]}
          >
            <View style={styles.listText}>
              <Text style={[styles.body, { color: tokens.textPrimary }]}>{tpl(component.title)}</Text>
              {component.subtitle ? (
                <Text style={[styles.footnote, { color: tokens.textSecondary }]}>
                  {tpl(component.subtitle)}
                </Text>
              ) : null}
            </View>
            {component.value ? (
              <Text style={[styles.body, { color: tokens.textSecondary }]}>{tpl(component.value)}</Text>
            ) : null}
            {component.action ? (
              <ChevronLeft size={18} color={tokens.textTertiary} style={styles.chevron} />
            ) : null}
          </PressableScale>
        );
      case 'button':
        return (
          <PressableScale
            key={key}
            accessibilityRole="button"
            accessibilityLabel={component.label}
            onPress={() => runAction(component.action)}
            style={[
              styles.button,
              component.style === 'ghost'
                ? { backgroundColor: tokens.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: tokens.borderSubtle }
                : { backgroundColor: tokens.accent },
            ]}
          >
            <Text
              style={[
                styles.buttonText,
                { color: component.style === 'ghost' ? tokens.accent : tokens.textInverse },
              ]}
            >
              {component.label}
            </Text>
          </PressableScale>
        );
      case 'input':
        return (
          <View key={key} style={styles.field}>
            <Text style={[styles.footnote, { color: tokens.textSecondary }]}>{component.label}</Text>
            <TextInput
              style={[
                styles.input,
                { color: tokens.textPrimary, borderColor: tokens.borderSubtle, backgroundColor: tokens.bg },
              ]}
              value={String(state.data[component.field] ?? '')}
              onChangeText={value => setField(component.field, value)}
              placeholder={component.placeholder}
              placeholderTextColor={tokens.textTertiary}
              keyboardType={
                component.inputType === 'decimal'
                  ? 'decimal-pad'
                  : component.inputType === 'number'
                    ? 'number-pad'
                    : 'default'
              }
              accessibilityLabel={component.label}
            />
          </View>
        );
      case 'switch':
        return (
          <View key={key} style={styles.switchRow}>
            <Text style={[styles.body, styles.listText, { color: tokens.textPrimary }]}>
              {component.label}
            </Text>
            <Switch
              value={state.data[component.field] === true}
              onValueChange={value => setField(component.field, value)}
              accessibilityLabel={component.label}
            />
          </View>
        );
      case 'segmented':
        return (
          <View key={key} style={[styles.segmented, { backgroundColor: tokens.fill }]}>
            {component.options.map(option => {
              const selected = state.data[component.field] === option;
              return (
                <PressableScale
                  key={option}
                  accessibilityRole="button"
                  accessibilityLabel={option}
                  onPress={() => setField(component.field, option)}
                  style={[styles.segment, selected && { backgroundColor: tokens.surface }]}
                >
                  <Text
                    style={[
                      styles.footnote,
                      { color: selected ? tokens.textPrimary : tokens.textSecondary },
                      selected && styles.segmentSelected,
                    ]}
                  >
                    {option}
                  </Text>
                </PressableScale>
              );
            })}
          </View>
        );
      case 'progress': {
        const value = Number(tpl(component.value)) || 0;
        const max = Number(tpl(component.max)) || 1;
        const ratio = Math.min(1, Math.max(0, value / max));
        return (
          <View key={key} style={styles.field}>
            <Text style={[styles.footnote, { color: tokens.textSecondary }]}>{component.label}</Text>
            <View style={[styles.progressTrack, { backgroundColor: tokens.fill }]}>
              <View
                style={[styles.progressFill, { backgroundColor: tokens.accent, width: `${ratio * 100}%` }]}
              />
            </View>
          </View>
        );
      }
      case 'empty':
        return (
          <View key={key} style={styles.empty}>
            <Text style={[styles.body, { color: tokens.textSecondary }]}>{tpl(component.text)}</Text>
          </View>
        );
      case 'divider':
        return <View key={key} style={[styles.divider, { backgroundColor: tokens.borderSubtle }]} />;
    }
  };

  return (
    <View style={[styles.root, { backgroundColor: tokens.bg }]}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {page.components.map((component, i) => renderComponent(component, `${page.id}-${i}`))}
      </ScrollView>
      {app.tabBar && stack.length === 1 ? (
        <View
          style={[
            styles.tabBar,
            { backgroundColor: tokens.surface, borderTopColor: tokens.borderSubtle },
          ]}
        >
          {app.tabBar.map(tab => {
            const selected = tab.page === pageId;
            return (
              <PressableScale
                key={tab.page}
                accessibilityRole="tab"
                accessibilityLabel={tab.label}
                onPress={() => runAction({ type: 'switchTab', page: tab.page })}
                style={styles.tab}
              >
                <Text
                  style={[
                    styles.tabLabel,
                    { color: selected ? tokens.accent : tokens.textSecondary },
                    selected && styles.segmentSelected,
                  ]}
                >
                  {tab.label}
                </Text>
              </PressableScale>
            );
          })}
        </View>
      ) : null}
      {toast ? (
        <View style={[styles.toast, { backgroundColor: tokens.textPrimary }]} pointerEvents="none">
          <Text style={[styles.footnote, { color: tokens.bg }]}>{toast}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: 16, gap: 16, paddingBottom: 32 },
  header: { gap: 4, paddingTop: 8 },
  eyebrow: { ...typeScale.footnote, fontWeight: '600', letterSpacing: 1 },
  title: { ...typeScale.title1 },
  subtitle: { ...typeScale.subheadline },
  sectionTitle: { ...typeScale.headline },
  body: { ...typeScale.body },
  footnote: { ...typeScale.footnote },
  statRow: { flexDirection: 'row', gap: 12 },
  stat: {
    flex: 1,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.actionCard,
    padding: 16,
    gap: 2,
  },
  statValue: { ...typeScale.title1 },
  statLabel: { ...typeScale.footnote },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.actionCard,
    padding: 16,
    gap: 12,
  },
  listCard: { paddingVertical: 4 },
  listRow: { flexDirection: 'row', alignItems: 'center' },
  listMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52 },
  listText: { flex: 1, gap: 2 },
  check: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkMark: { ...typeScale.footnote, fontWeight: '700' },
  doneText: { textDecorationLine: 'line-through', opacity: 0.55 },
  chevron: { transform: [{ rotate: '180deg' }] },
  deleteButton: { minWidth: 44, minHeight: 52, alignItems: 'center', justifyContent: 'center' },
  cell: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 56,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.actionCard,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  button: {
    minHeight: 50,
    borderRadius: 25,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  buttonText: { ...typeScale.headline },
  field: { gap: 6 },
  input: {
    minHeight: 50,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.actionCard,
    paddingHorizontal: 14,
    ...typeScale.body,
  },
  switchRow: { flexDirection: 'row', alignItems: 'center', minHeight: 52, gap: 12 },
  segmented: { flexDirection: 'row', borderRadius: radius.actionCard, padding: 3, gap: 3 },
  segment: { flex: 1, minHeight: 40, borderRadius: radius.actionCard, alignItems: 'center', justifyContent: 'center' },
  segmentSelected: { fontWeight: '600' },
  progressTrack: { height: 8, borderRadius: 4, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 4 },
  empty: { alignItems: 'center', paddingVertical: 28, paddingHorizontal: 16 },
  divider: { height: StyleSheet.hairlineWidth },
  tabBar: {
    flexDirection: 'row',
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingBottom: 8,
    paddingTop: 4,
  },
  tab: { flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  tabLabel: { ...typeScale.footnote },
  toast: {
    position: 'absolute',
    alignSelf: 'center',
    bottom: 96,
    borderRadius: 18,
    paddingHorizontal: 16,
    paddingVertical: 10,
    maxWidth: '85%',
  },
});
