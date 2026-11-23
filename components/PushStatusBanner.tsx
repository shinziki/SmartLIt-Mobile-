import React, { useEffect, useState } from 'react';
import { Linking } from 'react-native';

import { Banner } from '@/components/ui/m3';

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
  let action: { label: string; onPress: () => void; loading?: boolean } | undefined;
  switch (status.status) {
    case 'no-permission':
      text = 'Turn on notifications to hear about new sessions.';
      action = { label: 'Turn on', onPress: () => Linking.openSettings() };
      break;
    case 'failed':
      text = 'Session notifications aren’t set up on this phone yet.';
      action = { label: 'Retry', onPress: retry, loading: retrying };
      break;
    case 'unavailable':
      // An app-build problem (Firebase not set up), not something the athlete can fix:
      // only shown in development builds
      if (!__DEV__) return null;
      text = `Push notifications aren’t set up in this build. ${status.detail ?? ''}`;
      break;
    default:
      return null;
  }

  return <Banner icon="bell-off-outline" tone="warn" text={text} action={action} />;
}
