/**
 * SmartAthlete Material 3 building blocks.
 *
 * Small, consistent pieces every screen shares so the app reads the same everywhere:
 * a top app bar, section headers in sentence case, stat tiles, status chips, list rows,
 * banners and empty states. Colors come from the Paper MD3 theme (light + dark), plus a
 * theme-aware status palette (good / warn / bad / info / neutral) for readiness signals.
 */

import React from 'react';
import { Pressable, StyleProp, StyleSheet, View, ViewStyle } from 'react-native';
import { Button, Chip, Icon, IconButton, Surface, Text, TouchableRipple, useTheme } from 'react-native-paper';

import { Reveal, revealsOwnChildren, useRevealScope } from './Reveal';

// ─── Status palette ──────────────────────────────────────────

export type Tone = 'good' | 'warn' | 'bad' | 'info' | 'neutral' | 'primary';

export interface ToneColors {
  /** Text / icon color on the normal surface */
  fg: string;
  /** Tonal container background */
  container: string;
  /** Text / icon color on the container */
  onContainer: string;
}

export function useTone(tone: Tone): ToneColors {
  return useTones()[tone];
}

export function useTones(): Record<Tone, ToneColors> {
  const theme = useTheme();
  const dark = theme.dark;
  return {
    good: dark
      ? { fg: '#7DD9A0', container: '#0F5130', onContainer: '#B6F2C9' }
      : { fg: '#1E7D45', container: '#CDEFD8', onContainer: '#00391C' },
    warn: dark
      ? { fg: '#F8BD5C', container: '#5C3D00', onContainer: '#FFDDB0' }
      : { fg: '#8A5A00', container: '#FFE3B8', onContainer: '#2B1700' },
    bad: {
      fg: theme.colors.error,
      container: theme.colors.errorContainer,
      onContainer: theme.colors.onErrorContainer,
    },
    info: dark
      ? { fg: '#A8C8FF', container: '#00468A', onContainer: '#D6E3FF' }
      : { fg: '#1F5FA8', container: '#D6E3FF', onContainer: '#001B3E' },
    neutral: {
      fg: theme.colors.onSurfaceVariant,
      container: theme.colors.surfaceVariant,
      onContainer: theme.colors.onSurfaceVariant,
    },
    primary: {
      fg: theme.colors.primary,
      container: theme.colors.primaryContainer,
      onContainer: theme.colors.onPrimaryContainer,
    },
  };
}

// ─── Top app bar ─────────────────────────────────────────────

interface ScreenHeaderProps {
  title: string;
  subtitle?: string;
  /** Shows a back arrow (small top app bar) */
  onBack?: () => void;
  /** Trailing actions (icon buttons, avatar…) */
  right?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}

/**
 * M3 top app bar. Without `onBack` it is the "large" variant used on tab roots
 * (headline title); with `onBack` it is the "small" variant used on pushed screens.
 */
export function ScreenHeader({ title, subtitle, onBack, right, style }: ScreenHeaderProps) {
  const theme = useTheme();
  if (onBack) {
    return (
      <View style={[styles.smallBar, style]}>
        <IconButton icon="arrow-left" onPress={onBack} accessibilityLabel="Back" />
        <View style={{ flex: 1 }}>
          <Text variant="titleLarge" numberOfLines={1} style={{ color: theme.colors.onSurface }}>
            {title}
          </Text>
          {subtitle ? (
            <Text variant="bodySmall" numberOfLines={1} style={{ color: theme.colors.onSurfaceVariant }}>
              {subtitle}
            </Text>
          ) : null}
        </View>
        {right}
      </View>
    );
  }
  return (
    <View style={[styles.largeBar, style]}>
      <View style={{ flex: 1 }}>
        {subtitle ? (
          <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
        <Text variant="headlineMedium" numberOfLines={1} style={{ color: theme.colors.onSurface, fontWeight: '600' }}>
          {title}
        </Text>
      </View>
      {right}
    </View>
  );
}

// ─── Section header ──────────────────────────────────────────

export function SectionHeader({
  title,
  action,
  style,
}: {
  title: string;
  action?: { label: string; onPress: () => void };
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  return (
    <View style={[styles.sectionHeader, style]}>
      <Text variant="titleMedium" style={{ color: theme.colors.onSurface, fontWeight: '600', flex: 1 }}>
        {title}
      </Text>
      {action ? (
        <Button compact mode="text" onPress={action.onPress}>
          {action.label}
        </Button>
      ) : null}
    </View>
  );
}

// ─── Cards ───────────────────────────────────────────────────

/**
 * M3 card container. `filled` = surface container (default), `outlined` = border only,
 * `tonal` = primary container (for the one thing on a screen that matters most).
 */
export function M3Card({
  children,
  onPress,
  variant = 'filled',
  style,
  contentStyle,
  accessibilityLabel,
}: {
  children: React.ReactNode;
  onPress?: () => void;
  variant?: 'filled' | 'outlined' | 'tonal' | 'elevated';
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  const theme = useTheme();
  const bg =
    variant === 'tonal'
      ? theme.colors.primaryContainer
      : variant === 'outlined'
        ? theme.colors.surface
        : variant === 'elevated'
          ? theme.colors.elevation.level1
          : theme.colors.elevation.level2;
  const border =
    variant === 'outlined' ? { borderWidth: 1, borderColor: theme.colors.outlineVariant } : null;
  const inner = <View style={[styles.cardContent, contentStyle]}>{children}</View>;
  return (
    <Surface
      elevation={variant === 'elevated' ? 1 : 0}
      style={[styles.card, { backgroundColor: bg }, border, style]}
    >
      {/* Keys make React remount the body when a card switches between tappable and
          static; updating it in place left the new children unpainted on Android */}
      {onPress ? (
        <TouchableRipple
          key="tap"
          onPress={onPress}
          style={styles.cardRipple}
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel}
        >
          {inner}
        </TouchableRipple>
      ) : (
        <View key="static">{inner}</View>
      )}
    </Surface>
  );
}

// ─── Stat tile ───────────────────────────────────────────────

export function StatTile({
  icon,
  label,
  value,
  unit,
  sub,
  tone = 'primary',
  subTone,
  onPress,
  children,
  style,
}: {
  icon: string;
  label: string;
  value: string | number;
  unit?: string;
  sub?: string;
  tone?: Tone;
  subTone?: Tone;
  onPress?: () => void;
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const t = useTone(tone);
  const s = useTone(subTone ?? 'neutral');
  return (
    <M3Card onPress={onPress} style={[styles.tile, style]} contentStyle={styles.tileContent} accessibilityLabel={`${label}: ${value}${unit ? ` ${unit}` : ''}`}>
      <View style={styles.tileTop}>
        <View style={[styles.tileIcon, { backgroundColor: t.container }]}>
          <Icon source={icon} size={18} color={t.onContainer} />
        </View>
        {children}
      </View>
      <View style={styles.tileValueRow}>
        <Text variant="headlineSmall" style={{ color: theme.colors.onSurface, fontWeight: '700' }} numberOfLines={1}>
          {value}
        </Text>
        {unit ? (
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
            {unit}
          </Text>
        ) : null}
      </View>
      <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }} numberOfLines={1}>
        {label}
      </Text>
      {sub ? (
        <Text variant="labelMedium" style={{ color: s.fg }} numberOfLines={1}>
          {sub}
        </Text>
      ) : null}
    </M3Card>
  );
}

/** Two-column grid for StatTiles. */
/**
 * Two-column grid for StatTiles. Inside a RevealScrollView each tile reveals itself:
 * the left column slides in from the left, the right column from the right.
 */
export const TileGrid = revealsOwnChildren(function TileGrid({
  children,
  revealIndex = 0,
}: {
  children: React.ReactNode;
  /** Set by RevealScrollView: where the grid sits on the screen, for the stagger */
  revealIndex?: number;
}) {
  const scope = useRevealScope();
  if (!scope) return <View style={styles.grid}>{children}</View>;
  const tiles = React.Children.toArray(children).filter(React.isValidElement);
  return (
    <View style={styles.grid}>
      {tiles.map((tile, i) => (
        <Reveal
          key={tile.key ?? i}
          from={i % 2 === 0 ? 'left' : 'right'}
          index={revealIndex + Math.floor(i / 2)}
          style={styles.tile}
        >
          {/* The wrapper takes the column width; the tile fills it */}
          {React.cloneElement(tile as React.ReactElement<{ style?: StyleProp<ViewStyle> }>, {
            style: [(tile.props as { style?: StyleProp<ViewStyle> }).style, styles.tileFill],
          })}
        </Reveal>
      ))}
    </View>
  );
});

// ─── Status chip ─────────────────────────────────────────────

export function StatusChip({
  label,
  tone = 'neutral',
  icon,
  style,
}: {
  label: string;
  tone?: Tone;
  icon?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTone(tone);
  return (
    <View style={[styles.chip, { backgroundColor: t.container }, style]}>
      {icon ? <Icon source={icon} size={14} color={t.onContainer} /> : null}
      <Text variant="labelMedium" style={{ color: t.onContainer, fontWeight: '600' }} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

// ─── Filter chip ─────────────────────────────────────────────

/** M3 filter chip: outlined when off, tonal with a check when selected. */
export function FilterChip({
  label,
  selected,
  onPress,
  compact,
  icon,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  compact?: boolean;
  icon?: string;
}) {
  const theme = useTheme();
  return (
    <Chip
      mode="outlined"
      compact={compact}
      selected={selected}
      icon={selected ? undefined : icon}
      onPress={onPress}
      style={{
        backgroundColor: selected ? theme.colors.secondaryContainer : 'transparent',
        borderColor: selected ? theme.colors.secondaryContainer : theme.colors.outline,
      }}
      textStyle={{ color: selected ? theme.colors.onSecondaryContainer : theme.colors.onSurfaceVariant }}
    >
      {label}
    </Chip>
  );
}

// ─── List rows ───────────────────────────────────────────────

/** A group of rows on one filled card, separated by thin dividers. */
export function ListGroup({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const theme = useTheme();
  const items = React.Children.toArray(children).filter(Boolean);
  return (
    <Surface elevation={0} style={[styles.card, { backgroundColor: theme.colors.elevation.level2 }, style]}>
      {items.map((child, i) => (
        <View key={i}>
          {/* Inset divider: only the line is indented, not the row */}
          {i > 0 ? (
            <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: theme.colors.outlineVariant, marginLeft: 16 }} />
          ) : null}
          {child}
        </View>
      ))}
    </Surface>
  );
}

export function ListRow({
  title,
  subtitle,
  left,
  right,
  icon,
  onPress,
  onLongPress,
  chevron,
}: {
  title: string;
  subtitle?: string;
  left?: React.ReactNode;
  right?: React.ReactNode;
  icon?: string;
  onPress?: () => void;
  onLongPress?: () => void;
  /** Defaults to true when the row is pressable */
  chevron?: boolean;
}) {
  const theme = useTheme();
  const body = (
    <View style={styles.row}>
      {left ?? (icon ? <Icon source={icon} size={22} color={theme.colors.onSurfaceVariant} /> : null)}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text variant="bodyLarge" style={{ color: theme.colors.onSurface }} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {right}
      {onPress && chevron !== false ? (
        <Icon source="chevron-right" size={20} color={theme.colors.onSurfaceVariant} />
      ) : null}
    </View>
  );
  return onPress ? (
    <TouchableRipple onPress={onPress} onLongPress={onLongPress} accessibilityRole="button">
      {body}
    </TouchableRipple>
  ) : (
    body
  );
}

// ─── Avatar with initials ────────────────────────────────────

export function Initials({ name, size = 40, tone = 'primary' }: { name: string; size?: number; tone?: Tone }) {
  const t = useTone(tone);
  const initials =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase())
      .join('') || '?';
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: t.container, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: t.onContainer, fontWeight: '700', fontSize: size * 0.36 }}>{initials}</Text>
    </View>
  );
}

// ─── Banner ──────────────────────────────────────────────────

export function Banner({
  icon,
  text,
  title,
  tone = 'warn',
  action,
  onPress,
  style,
}: {
  icon: string;
  text: string;
  title?: string;
  tone?: Tone;
  action?: { label: string; onPress: () => void; loading?: boolean };
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTone(tone);
  const body = (
    <View style={styles.banner}>
      <Icon source={icon} size={22} color={t.onContainer} />
      <View style={{ flex: 1, gap: 2 }}>
        {title ? (
          <Text variant="titleSmall" style={{ color: t.onContainer, fontWeight: '700' }}>
            {title}
          </Text>
        ) : null}
        <Text variant="bodyMedium" style={{ color: t.onContainer }}>
          {text}
        </Text>
      </View>
      {action ? (
        <Button compact mode="text" textColor={t.onContainer} onPress={action.onPress} loading={action.loading} disabled={action.loading}>
          {action.label}
        </Button>
      ) : onPress ? (
        <Icon source="chevron-right" size={20} color={t.onContainer} />
      ) : null}
    </View>
  );
  return (
    <Surface elevation={0} style={[styles.card, { backgroundColor: t.container }, style]}>
      {onPress ? (
        <TouchableRipple onPress={onPress} style={styles.cardRipple} accessibilityRole="button">
          {body}
        </TouchableRipple>
      ) : (
        body
      )}
    </Surface>
  );
}

// ─── Empty state ─────────────────────────────────────────────

export function EmptyState({
  icon,
  title,
  body,
  action,
  style,
}: {
  icon: string;
  title: string;
  body?: string;
  action?: { label: string; icon?: string; onPress: () => void };
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  return (
    <View style={[styles.empty, style]}>
      <View style={[styles.emptyIcon, { backgroundColor: theme.colors.elevation.level3 }]}>
        <Icon source={icon} size={32} color={theme.colors.onSurfaceVariant} />
      </View>
      <Text variant="titleMedium" style={{ color: theme.colors.onSurface, textAlign: 'center' }}>
        {title}
      </Text>
      {body ? (
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, textAlign: 'center' }}>
          {body}
        </Text>
      ) : null}
      {action ? (
        <Button mode="contained-tonal" icon={action.icon} onPress={action.onPress} style={{ marginTop: 8 }}>
          {action.label}
        </Button>
      ) : null}
    </View>
  );
}

// ─── Small helpers ───────────────────────────────────────────

/** Meta line item: icon + text, e.g. "🕑 4:00–5:30 PM" without emoji. */
export function Meta({ icon, text, color }: { icon: string; text: string; color?: string }) {
  const theme = useTheme();
  const c = color ?? theme.colors.onSurfaceVariant;
  return (
    <View style={styles.meta}>
      <Icon source={icon} size={16} color={c} />
      <Text variant="bodyMedium" style={{ color: c, flexShrink: 1 }} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

/** Pressable wrapper with an opacity press state (for custom content). */
export function PressableArea({
  onPress,
  children,
  style,
  accessibilityLabel,
}: {
  onPress: () => void;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [style, pressed && { opacity: 0.7 }]}
    >
      {children}
    </Pressable>
  );
}

export const SCREEN_PADDING = 16;

const styles = StyleSheet.create({
  smallBar: { flexDirection: 'row', alignItems: 'center', paddingRight: 8, minHeight: 64 },
  largeBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: SCREEN_PADDING,
    paddingTop: 12,
    paddingBottom: 8,
  },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', minHeight: 40, marginTop: 8 },
  card: { borderRadius: 16, overflow: 'hidden' },
  cardRipple: { borderRadius: 16 },
  cardContent: { padding: 16 },
  tile: { flexBasis: '47%', flexGrow: 1 },
  tileFill: { flexBasis: 'auto', flexGrow: 1 },
  tileContent: { padding: 16, gap: 2 },
  tileTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  tileIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  tileValueRow: { flexDirection: 'row', alignItems: 'baseline', gap: 4 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 4,
    borderRadius: 8,
    paddingHorizontal: 8,
    height: 26,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingVertical: 12, minHeight: 56 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  empty: { alignItems: 'center', gap: 8, paddingVertical: 32, paddingHorizontal: 24 },
  emptyIcon: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
