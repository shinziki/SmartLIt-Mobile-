import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Card, Divider, IconButton, List, Text, useTheme } from 'react-native-paper';

/** Small label shown above a group of menu rows. */
export function GroupLabel({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text variant="titleSmall" style={[styles.groupLabel, { color: theme.colors.primary }]}>
      {children}
    </Text>
  );
}

/** A rounded card that holds several MenuRows separated by dividers. */
export function MenuGroup({ label, children }: { label?: string; children: React.ReactNode }) {
  const theme = useTheme();
  const rows = React.Children.toArray(children);
  return (
    <View style={styles.groupWrap}>
      {label ? <GroupLabel>{label}</GroupLabel> : null}
      <Card mode="contained" style={{ borderRadius: 16, backgroundColor: theme.colors.elevation.level2 }}>
        <Card.Content style={styles.groupContent}>
          {rows.map((row, i) => (
            <React.Fragment key={i}>
              {i > 0 ? <Divider /> : null}
              {row}
            </React.Fragment>
          ))}
        </Card.Content>
      </Card>
    </View>
  );
}

/** A tappable row (icon, title, short subtitle, chevron) that opens a profile section. */
export function MenuRow({
  icon,
  title,
  subtitle,
  onPress,
}: {
  icon: string;
  title: string;
  subtitle?: string;
  onPress: () => void;
}) {
  return (
    <List.Item
      title={title}
      description={subtitle}
      descriptionNumberOfLines={1}
      left={(p) => <List.Icon {...p} icon={icon} />}
      right={(p) => <List.Icon {...p} icon="chevron-right" />}
      onPress={onPress}
      style={styles.row}
    />
  );
}

/** Header shown on a section page: back button + title. */
export function SectionHeader({ title, onBack }: { title: string; onBack: () => void }) {
  const theme = useTheme();
  return (
    <View style={styles.sectionHeader}>
      <IconButton icon="arrow-left" onPress={onBack} accessibilityLabel="Back to profile" style={{ marginLeft: -8 }} />
      <Text variant="titleLarge" style={{ color: theme.colors.onSurface, fontWeight: '600' }}>
        {title}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  groupWrap: { gap: 8 },
  groupLabel: { fontWeight: '600', marginLeft: 16 },
  groupContent: { paddingVertical: 0, paddingHorizontal: 0 },
  row: { paddingVertical: 8 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 56 },
});

