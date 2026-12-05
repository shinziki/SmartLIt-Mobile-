import React from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { Portal, useTheme } from 'react-native-paper';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AthleteDetailView from '@/components/coach/AthleteDetailView';
import { closeAthleteDetail, useAthleteDetailTarget } from '@/lib/athleteDetailModal';

/**
 * The athlete's full details in a window centred on the screen, over a dark backdrop
 * (same as the web portal). Closes with ✕, the back button or a tap outside.
 * Mounted once in the coach layout; screens open it with openAthleteDetail().
 */
export default function AthleteDetailModal() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const target = useAthleteDetailTarget();

  return (
    <Modal
      visible={target != null}
      transparent
      animationType="fade"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={closeAthleteDetail}
    >
      {/* Dialogs opened from the details (jersey number, team) show above this window */}
      <Portal.Host>
        <View
          style={[
            styles.overlay,
            { paddingTop: insets.top + 16, paddingBottom: insets.bottom + 16 },
          ]}
        >
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={closeAthleteDetail}
            accessibilityRole="button"
            accessibilityLabel="Close athlete details"
          />
          {target && (
            <View
              style={[styles.card, { backgroundColor: theme.colors.background }]}
              accessibilityViewIsModal
            >
              <AthleteDetailView
                key={String(target.id)}
                id={String(target.id)}
                name={target.name}
                jersey={target.jersey ?? ''}
                photo={target.photo}
                mode="modal"
                onClose={closeAthleteDetail}
              />
            </View>
          )}
        </View>
      </Portal.Host>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    backgroundColor: 'rgba(0, 0, 0, 0.7)',
  },
  card: {
    width: '100%',
    maxWidth: 560,
    height: '100%',
    maxHeight: 760,
    borderRadius: 28,
    overflow: 'hidden',
  },
});
