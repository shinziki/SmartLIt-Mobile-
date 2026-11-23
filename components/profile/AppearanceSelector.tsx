import { ThemePreference, useThemePreference } from '@/lib/themePreference';
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Card, SegmentedButtons, Text, useTheme } from 'react-native-paper';

/** Card with a System / Light / Dark selector. */
export default function AppearanceSelector() {
  const theme = useTheme();
  const { preference, setPreference } = useThemePreference();

  return (
    <View style={{ gap: 8 }}>
      <Text variant="titleSmall" style={[styles.label, { color: theme.colors.primary }]}>
        Appearance
      </Text>
      <Card mode="contained" style={{ borderRadius: 16, backgroundColor: theme.colors.elevation.level2 }}>
        <Card.Content>
          <SegmentedButtons
            value={preference}
            onValueChange={(v) => setPreference(v as ThemePreference)}
            buttons={[
              { value: 'system', label: 'System', icon: 'cellphone' },
              { value: 'light', label: 'Light', icon: 'white-balance-sunny' },
              { value: 'dark', label: 'Dark', icon: 'weather-night' },
            ]}
          />
        </Card.Content>
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  label: { fontWeight: '600', marginLeft: 16 },
});

