import {
  Children,
  cloneElement,
  isValidElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, Copy, Maximize2, Minus, Plus, Table2, X } from 'lucide-react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { IconButton } from '@/components/IconButton';
import { useI18n } from '@/i18n/I18nProvider';
import { copyText } from '@/platform/clipboard';
import { haptics } from '@/platform/haptics';
import { continuousCorners, radius, scaleType, typeScale, useTheme } from '@/theme';
import {
  columnWidthsFromMeasured,
  estimateColumnWidths,
  stepTableFont,
  tableNeedsScroll,
  tableToTsv,
} from '@/utils/table-layout';

/**
 * Markdown tables as a card: header band (dimensions, copy, expand) over a
 * grid with one shared width per column, cell text wrapped, and horizontal
 * scrolling only when the grid is wider than the reading column. A
 * scrollable table fades at its trailing edge until scrolled to the end.
 * Tapping the grid (or expand) opens a full-screen viewer where the whole
 * table can be scrolled both ways, resized, and copied cell by cell —
 * wide tables are unreadable squeezed into a message bubble.
 */
export function MarkdownTable({
  children,
  style,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { tokens } = useTheme();
  const { t: strings } = useI18n();
  const [viewerOpen, setViewerOpen] = useState(false);
  const [viewportW, setViewportW] = useState(0);
  const [contentW, setContentW] = useState(0);
  const [atEnd, setAtEnd] = useState(false);
  // Latest offset and widths, read by every handler: layout and content-size
  // events can land in one batch, before state from the other is rendered.
  const scroll = useRef({ x: 0, viewport: 0, content: 0 });
  const [measured, setMeasured] = useState<number[][]>([]);
  const colWidths = useMemo(() => columnWidthsFromMeasured(measured), [measured]);
  const rows = useMemo(() => extractRows(children), [children]);
  const colCount = rows.reduce((max, row) => Math.max(max, row.length), 0);

  const handleCellLayout = useCallback((row: number, col: number, width: number) => {
    const w = Math.ceil(width);
    setMeasured(prev => {
      if (prev[row]?.[col] === w) {
        return prev;
      }
      const next = prev.map(cells => [...cells]);
      (next[row] ??= [])[col] = w;
      return next;
    });
  }, []);

  const rowCounter = { index: 0 };
  const grid = mapRows(children, rowCounter, (cell, row, col) => {
    const width = colWidths[col];
    return cloneElement(cell, {
      style: [cell.props.style, width ? { width, minWidth: width, maxWidth: width } : null],
      onLayout: (event: LayoutChangeEvent) =>
        handleCellLayout(row, col, event.nativeEvent.layout.width),
    });
  });
  const needsScroll = tableNeedsScroll(contentW, viewportW);
  const trackEnd = () => {
    const { x, viewport, content } = scroll.current;
    setAtEnd(x + viewport >= content - 1);
  };
  // The card owns the frame; the renderer's table style keeps only layout.
  const flat = StyleSheet.flatten(style) ?? {};
  const {
    borderWidth: _bw,
    borderColor: _bc,
    borderRadius: _br,
    overflow: _of,
    ...gridStyle
  } = flat;

  return (
    <View
      style={[
        styles.card,
        continuousCorners,
        { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
      ]}
    >
      <View style={[styles.header, { borderBottomColor: tokens.borderSubtle }]}>
        <View style={styles.headerTitle}>
          <Table2 size={15} color={tokens.textSecondary} strokeWidth={1.8} />
          <Text style={[styles.headerLabel, { color: tokens.textSecondary }]} numberOfLines={1}>
            {strings.table.title}
            {rows.length > 0 ? ` · ${strings.table.dimensions(rows.length, colCount)}` : ''}
          </Text>
        </View>
        <View style={styles.headerActions}>
          {rows.length > 0 ? <CopyTableButton rows={rows} /> : null}
          <IconButton
            label={strings.table.showAll}
            size={32}
            onPress={() => setViewerOpen(true)}
            testID="table-expand"
          >
            <Maximize2 size={16} color={tokens.textSecondary} strokeWidth={1.8} />
          </IconButton>
        </View>
      </View>
      <View>
        <ScrollView
          horizontal
          nestedScrollEnabled
          scrollEnabled={needsScroll}
          // Exception: tables may show a transient bar while scrolling.
          // Everywhere else in the app keeps indicators off.
          showsHorizontalScrollIndicator={needsScroll}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.content}
          scrollEventThrottle={32}
          onScroll={event => {
            const { contentOffset, layoutMeasurement, contentSize } = event.nativeEvent;
            scroll.current = {
              x: contentOffset.x,
              viewport: layoutMeasurement.width,
              content: contentSize.width,
            };
            trackEnd();
          }}
          onLayout={event => {
            const width = event.nativeEvent.layout.width;
            scroll.current.viewport = width;
            setViewportW(width);
            trackEnd();
          }}
          onContentSizeChange={width => {
            scroll.current.content = width;
            setContentW(width);
            trackEnd();
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={strings.table.showAll}
            accessibilityHint={needsScroll ? strings.table.hint : undefined}
            onPress={() => setViewerOpen(true)}
            testID="table-open"
          >
            <View style={gridStyle}>{grid}</View>
          </Pressable>
        </ScrollView>
        {needsScroll && !atEnd ? (
          <View pointerEvents="none" style={styles.fade}>
            <Svg width="100%" height="100%">
              <Defs>
                <LinearGradient id="tableFade" x1="0" y1="0" x2="1" y2="0">
                  <Stop offset="0" stopColor={tokens.surface} stopOpacity="0" />
                  <Stop offset="1" stopColor={tokens.surface} stopOpacity="1" />
                </LinearGradient>
              </Defs>
              <Rect x="0" y="0" width="100%" height="100%" fill="url(#tableFade)" />
            </Svg>
          </View>
        ) : null}
      </View>
      <TableViewer
        visible={viewerOpen}
        onClose={() => setViewerOpen(false)}
        rows={rows}
        fallback={children}
      />
    </View>
  );
}

/** Copy the whole table as TSV with a transient check swap. */
function CopyTableButton({ rows, size = 32 }: { rows: string[][]; size?: number }) {
  const { tokens } = useTheme();
  const { t: strings } = useI18n();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <IconButton
      label={copied ? strings.table.copied : strings.table.copy}
      size={size}
      onPress={() => {
        void copyText(tableToTsv(rows)).then(ok => {
          if (!ok) {
            return;
          }
          haptics.selection();
          setCopied(true);
        });
      }}
      testID="table-copy"
    >
      {copied ? (
        <Check size={16} color={tokens.success} strokeWidth={2} />
      ) : (
        <Copy size={16} color={tokens.textSecondary} strokeWidth={1.8} />
      )}
    </IconButton>
  );
}

/**
 * Full-screen table viewer: header row pinned while the body scrolls
 * vertically, the whole grid scrolls horizontally, font size steps up and
 * down, and a long press copies one cell. Built from the parsed cell text
 * so column widths are known up front — no measure flicker.
 */
function TableViewer({
  visible,
  onClose,
  rows,
  fallback,
}: {
  visible: boolean;
  onClose: () => void;
  rows: string[][];
  fallback: ReactNode;
}) {
  const { tokens } = useTheme();
  const { t: strings } = useI18n();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const { fontScale } = useWindowDimensions();
  const [fontStep, setFontStep] = useState(1);
  const [copiedCell, setCopiedCell] = useState<string | null>(null);

  useEffect(() => {
    if (!copiedCell) {
      return;
    }
    const timer = setTimeout(() => setCopiedCell(null), 1600);
    return () => clearTimeout(timer);
  }, [copiedCell]);

  const cellText = scaleType(typeScale.subheadline, fontStep);
  const widths = useMemo(
    () => estimateColumnWidths(rows, cellText.fontSize * fontScale),
    [rows, cellText.fontSize, fontScale],
  );
  const totalWidth = widths.reduce((sum, w) => sum + w, 0);
  const colCount = widths.length;
  const [head, ...body] = rows;

  const renderRow = (row: string[], rowIndex: number, isHead: boolean) => (
    <View
      key={rowIndex}
      style={[
        styles.viewerRow,
        { borderBottomColor: tokens.borderSubtle },
        isHead
          ? { backgroundColor: tokens.overlaySubtle }
          : rowIndex % 2 === 0
            ? { backgroundColor: tokens.overlaySubtle }
            : null,
      ]}
    >
      {widths.map((width, col) => {
        const text = row[col] ?? '';
        const key = `${rowIndex}:${col}`;
        return (
          <Pressable
            key={col}
            accessibilityRole="button"
            accessibilityLabel={`${text}. ${strings.table.copyCell}`}
            onLongPress={() => {
              void copyText(text).then(ok => {
                if (!ok) {
                  return;
                }
                haptics.selection();
                setCopiedCell(key);
              });
            }}
            style={[
              styles.viewerCell,
              { width, borderRightColor: tokens.borderSubtle },
              copiedCell === key ? { backgroundColor: tokens.overlayPressed } : null,
            ]}
          >
            <Text
              style={[
                cellText,
                {
                  color: isHead ? tokens.textPrimary : tokens.textBody,
                  fontWeight: isHead ? '600' : '400',
                },
              ]}
            >
              {text}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );

  return (
    <Modal
      visible={visible}
      animationType={reduceMotion ? 'fade' : 'slide'}
      onRequestClose={onClose}
    >
      <View
        style={[
          styles.viewer,
          {
            backgroundColor: tokens.surface,
            paddingTop: insets.top,
            paddingLeft: insets.left,
            paddingRight: insets.right,
          },
        ]}
      >
        <View style={[styles.viewerHeader, { borderBottomColor: tokens.borderSubtle }]}>
          <Text style={[styles.viewerTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
            {strings.table.title}
            {rows.length > 0 ? ` · ${strings.table.dimensions(rows.length, colCount)}` : ''}
            {copiedCell ? ` · ${strings.table.copied}` : ''}
          </Text>
          <View style={styles.headerActions}>
            <IconButton
              label={strings.table.fontSmaller}
              size={36}
              onPress={() => setFontStep(step => stepTableFont(step, -1))}
              testID="table-font-smaller"
            >
              <Minus size={18} color={tokens.textSecondary} strokeWidth={1.8} />
            </IconButton>
            <IconButton
              label={strings.table.fontLarger}
              size={36}
              onPress={() => setFontStep(step => stepTableFont(step, 1))}
              testID="table-font-larger"
            >
              <Plus size={18} color={tokens.textSecondary} strokeWidth={1.8} />
            </IconButton>
            {rows.length > 0 ? <CopyTableButton rows={rows} size={36} /> : null}
            <IconButton
              label={strings.common.close}
              size={36}
              onPress={onClose}
              testID="table-close"
            >
              <X size={18} color={tokens.textSecondary} strokeWidth={1.8} />
            </IconButton>
          </View>
        </View>
        {rows.length > 0 ? (
          <ScrollView
            horizontal
            nestedScrollEnabled
            // Table exception: transient bar while scrolling sideways.
            showsHorizontalScrollIndicator
            showsVerticalScrollIndicator={false}
            style={styles.viewerBody}
            contentContainerStyle={{ paddingBottom: insets.bottom }}
          >
            <View style={{ width: Math.max(totalWidth, 1) }}>
              {head ? renderRow(head, 0, true) : null}
              <ScrollView
                nestedScrollEnabled
                showsVerticalScrollIndicator={false}
                showsHorizontalScrollIndicator={false}
                style={styles.viewerBody}
              >
                {body.map((row, index) => renderRow(row, index + 1, false))}
              </ScrollView>
            </View>
          </ScrollView>
        ) : (
          <ScrollView
            style={styles.viewerBody}
            showsVerticalScrollIndicator={false}
            showsHorizontalScrollIndicator={false}
          >
            <ScrollView
              horizontal
              nestedScrollEnabled
              showsHorizontalScrollIndicator
              showsVerticalScrollIndicator={false}
            >
              <View>{fallback}</View>
            </ScrollView>
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

type CellProps = {
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
  onLayout?: (event: LayoutChangeEvent) => void;
};

/**
 * The markdown renderer emits thead/tbody → tr → th/td as plain Views; rows
 * are the ones carrying our row direction. Walk that tree so every cell can
 * be measured and then pinned to its column's shared width.
 */
function mapRows(
  node: ReactNode,
  rowCounter: { index: number },
  visit: (cell: ReactElement<CellProps>, row: number, col: number) => ReactElement,
): ReactNode {
  return Children.map(node, child => {
    if (!isValidElement<CellProps>(child)) {
      return child;
    }
    const flat = StyleSheet.flatten(child.props.style) ?? {};
    if (flat.flexDirection === 'row') {
      const row = rowCounter.index++;
      const cells = Children.map(child.props.children, (cell, col) =>
        isValidElement<CellProps>(cell) ? visit(cell, row, col) : cell,
      );
      return cloneElement(child, { children: cells });
    }
    return cloneElement(child, {
      children: mapRows(child.props.children, rowCounter, visit),
    });
  });
}

/** Cell text per row, read out of the renderer's View tree. */
function extractRows(node: ReactNode): string[][] {
  const rows: string[][] = [];
  const walk = (current: ReactNode) => {
    Children.forEach(current, child => {
      if (!isValidElement<CellProps>(child)) {
        return;
      }
      const flat = StyleSheet.flatten(child.props.style) ?? {};
      if (flat.flexDirection === 'row') {
        const cells: string[] = [];
        Children.forEach(child.props.children, cell => {
          cells.push(isValidElement(cell) ? extractText(cell) : '');
        });
        rows.push(cells);
        return;
      }
      walk(child.props.children);
    });
  };
  walk(node);
  return rows;
}

function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (!isValidElement<CellProps>(node)) {
    return '';
  }
  const parts: string[] = [];
  Children.forEach(node.props.children, child => {
    parts.push(extractText(child));
  });
  return parts.join('').trim();
}

const styles = StyleSheet.create({
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.card,
    overflow: 'hidden',
    marginVertical: 8,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingLeft: 12,
    paddingRight: 4,
    minHeight: 40,
  },
  headerTitle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  headerLabel: {
    ...typeScale.caption2,
    flexShrink: 1,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  content: {
    flexGrow: 0,
  },
  fade: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    width: 32,
  },
  viewer: {
    flex: 1,
  },
  viewerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    minHeight: 52,
    gap: 8,
  },
  viewerTitle: {
    ...typeScale.headline,
    flexShrink: 1,
  },
  viewerBody: {
    flex: 1,
  },
  viewerRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  viewerCell: {
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderRightWidth: StyleSheet.hairlineWidth,
    justifyContent: 'center',
  },
});
