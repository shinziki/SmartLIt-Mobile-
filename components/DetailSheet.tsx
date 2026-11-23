import React from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Icon, Text, useTheme } from 'react-native-paper';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/**
 * Bottom sheet with the details behind a home-screen card. Tapping a card opens it; the
 * content is plain data (headline number, sections of rows, notes) so every card can use it.
 */

export interface DetailRow {
  label: string;
  value?: string;
  /** Smaller grey line under the label */
  sub?: string;
  color?: string;
  icon?: string;
  /** Makes the row tappable (e.g. open an athlete) */
  onPress?: () => void;
}

export interface DetailSection {
  title: string;
  rows?: DetailRow[];
  /** Shown when rows is empty */
  empty?: string;
  /** A paragraph instead of / after the rows */
  text?: string;
}

export interface DetailContent {
  title: string;
  icon: string;
  /** Big number at the top, e.g. "82%" */
  value?: string;
  valueColor?: string;
  /** Line under the big number */
  caption?: string;
  sections: DetailSection[];
  action?: { label: string; icon?: string; onPress: () => void };
}

export default function DetailSheet({ content, onClose }: { content: DetailContent | null; onClose: () => void }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  if (!content) return null;

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close details" />
      <View
        style={[
          styles.sheet,
          { backgroundColor: theme.colors.elevation.level1, paddingBottom: Math.max(insets.bottom, 12) + 8 },
        ]}
      >
        <View style={[styles.handle, { backgroundColor: theme.colors.outlineVariant }]} />
        <View style={styles.header}>
          <View style={[styles.iconWrap, { backgroundColor: theme.colors.secondaryContainer }]}>
            <Icon source={content.icon} size={22} color={theme.colors.onSecondaryContainer} />
          </View>
          <Text variant="titleLarge" style={[styles.title, { color: theme.colors.onSurface }]} numberOfLines={2}>
            {content.title}
          </Text>
          <Pressable onPress={onClose} hitSlop={12} accessibilityLabel="Close">
            <Icon source="close" size={22} color={theme.colors.onSurfaceVariant} />
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={{ paddingBottom: 8 }} showsVerticalScrollIndicator={false}>
          {content.value !== undefined && (
            <View style={styles.hero}>
              <Text variant="displaySmall" style={{ fontWeight: '700', color: content.valueColor ?? theme.colors.onSurface }}>
                {content.value}
              </Text>
              {content.caption ? (
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, textAlign: 'center' }}>
                  {content.caption}
                </Text>
              ) : null}
            </View>
          )}

          {content.sections.map((s) => (
            <View key={s.title} style={styles.section}>
              <Text variant="titleSmall" style={[styles.sectionTitle, { color: theme.colors.primary }]}>
                {s.title}
              </Text>
              {s.rows && s.rows.length > 0
                ? s.rows.map((r, i) => (
                    <Pressable
                      key={`${r.label}-${i}`}
                      onPress={r.onPress}
                      disabled={!r.onPress}
                      style={({ pressed }) => [
                        styles.row,
                        { borderTopColor: theme.colors.outlineVariant, borderTopWidth: i === 0 ? 0 : StyleSheet.hairlineWidth },
                        pressed && { opacity: 0.6 },
                      ]}
                    >
                      {r.icon ? <Icon source={r.icon} size={18} color={r.color ?? theme.colors.onSurfaceVariant} /> : null}
                      <View style={{ flex: 1 }}>
                        <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, fontWeight: '600' }} numberOfLines={2}>
                          {r.label}
                        </Text>
                        {r.sub ? (
                          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }} numberOfLines={2}>
                            {r.sub}
                          </Text>
                        ) : null}
                      </View>
                      {r.value ? (
                        <Text variant="bodyMedium" style={{ color: r.color ?? theme.colors.onSurface, fontWeight: '700' }}>
                          {r.value}
                        </Text>
                      ) : null}
                      {r.onPress ? <Icon source="chevron-right" size={18} color={theme.colors.onSurfaceVariant} /> : null}
                    </Pressable>
                  ))
                : s.empty && !s.text
                  ? <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{s.empty}</Text>
                  : null}
              {s.text ? (
                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, lineHeight: 19, marginTop: s.rows?.length ? 8 : 0 }}>
                  {s.text}
                </Text>
              ) : null}
            </View>
          ))}
        </ScrollView>

        {content.action && (
          <Button
            mode="contained"
            icon={content.action.icon}
            onPress={() => {
              onClose();
              content.action!.onPress();
            }}
            style={{ marginTop: 8 }}
            contentStyle={{ height: 48 }}
          >
            {content.action.label}
          </Button>
        )}
      </View>
    </Modal>
  );
}

/**
 * Affordance for tappable cards. Kept as a quiet chevron only: cards already show a
 * ripple when pressed, so a "Details" label on every card was visual noise.
 */
export function TapHint(_: { label?: string }) {
  const theme = useTheme();
  return (
    <View style={styles.hint}>
      <Icon source="chevron-right" size={18} color={theme.colors.onSurfaceVariant} />
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    maxHeight: '85%',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 18,
    paddingTop: 8,
  },
  handle: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, marginBottom: 10 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 6 },
  iconWrap: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, fontWeight: '600' },
  hero: { alignItems: 'center', paddingVertical: 12, gap: 2 },
  section: { marginTop: 20 },
  sectionTitle: { fontWeight: '600', marginBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, minHeight: 48 },
  hint: { position: 'absolute', top: 12, right: 12 },
});
