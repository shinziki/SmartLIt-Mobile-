import { router } from 'expo-router';
import { Alert } from 'react-native';

import { ARCHIVED_ACCOUNT_MESSAGE } from './athleteArchive';
import { signOutOnThisPhone } from './authRole';
import { invalidateAthleteRecordCache } from './sessionService';

let signingOut = false;

/**
 * The coach archived this athlete's account (lib/athleteArchive.ts): sign out on this
 * phone, say why, and go to Athlete sign in (which refuses the account from now on).
 */
export async function signOutArchivedAthlete(): Promise<void> {
  if (signingOut) return;
  signingOut = true;
  try {
    await signOutOnThisPhone().catch(() => undefined);
    invalidateAthleteRecordCache();
    router.replace('/athlete-sign-in');
    Alert.alert('Account archived', ARCHIVED_ACCOUNT_MESSAGE);
  } finally {
    signingOut = false;
  }
}
