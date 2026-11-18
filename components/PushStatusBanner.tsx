import React, { useEffect, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { Button, Icon, Surface, Text } from 'react-native-paper';

import { PushStatus, registerForPushNotifications, subscribePushStatus } from '@/lib/pushNotifications';

/**
 * Tells the athlete when this phone won't get "new session" notifications while the app
 * is closed, and how to fix it. Nothing is shown when notifications work.
 */
export default function PushStatusBanner() {
  const [status, setStatus] = useState<PushStatus>({ status: 'unknown', detail: null });
  const [retrying, setRetrying] = useState(false);
  useEffect(() => subscribePushStatus(setStatus), []);

  const retry = async () => {
    setRetrying(true);
    await registerForPushNotifications().catch(() => undefined);
    setRetrying(false);
  };

  let text: string;
  let action: React.ReactNode = null;
  switch (status.status) {
    case 'no-permission':
      text = 'Notifications are off, so you won’t hear about new sessions while the app is closed.';
      action = (
        <Button compact mode="contained-tonal" onPress={() => Linking.openSettings()}>
          Turn on
        </Button>
      );
      break;
    case 'failed':
      text = 'This phone isn’t registered for session notifications yet.';
      action = (
        <Button compact mode="contained-tonal" loading={retrying} disabled={retrying} onPress={retry}>
          Retry
        </Button>
      );
      break;
    case 'unavailable':
      // An app-build problem (Firebase not set up), not something the athlete can fix:
      // only shown in development builds
      if (!__DEV__) return null;
      text = `Push notifications aren’t set up in this build (add google-services.json and rebuild). ${status.detail ?? ''}`;
      break;
    default:
      return null;
  }

  return (
    <Surface style={styles.banner} elevation={0}>
      <Icon source="bell-off-outline" size={20} color="#92400E" />
      <Text style={styles.text}>{text}</Text>
      {action ? <View>{action}</View> : null}
    </Surface>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#FEF3C7',
    borderRadius: 14,
    padding: 12,
    marginBottom: 12,
  },
  text: { flex: 1, color: '#78350F', fontSize: 13 },
});
