import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Alert, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Checkbox, Icon, Surface, Text, TouchableRipple, useTheme } from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';

import { signOutOnThisPhone } from '@/lib/authRole';
import { clearCoachLogin } from '@/lib/coachSession';
import { consentUserId, recordConsent, type ConsentRole } from '@/lib/privacyConsent';

/**
 * Privacy & data consent (RA 10173). New athletes see this after signing in and before
 * pairing their watch; new coaches after signing in and before the coach screens. Everyone
 * sees it again when the notice changes (CONSENT_VERSION in lib/privacyConsent.ts — bump
 * it whenever this text changes).
 */

type Section = { icon: string; title: string; lines: string[] };

const ATHLETE_SECTIONS: Section[] = [
  {
    icon: 'account-outline',
    title: 'What we collect',
    lines: [
      'Account details: name, username, email, birthdate and gender. Names and emails are stored masked.',
      'Location: only when you check in and during venue sessions, to confirm you are at the venue.',
      'Watch data during sessions: heart rate, steps, distance, jumps, reps, movement load, and whether the watch is on your wrist.',
      'Face checks: the camera compares your face with your profile picture on this phone. These photos are not uploaded.',
      'Session records: check-in time, drills, results and identity checks.',
    ],
  },
  {
    icon: 'target',
    title: 'Why',
    lines: [
      'To confirm your attendance and that you are the one wearing your watch.',
      'To track your training load and readiness, and keep you safe while training.',
    ],
  },
  {
    icon: 'eye-outline',
    title: 'Who can see it',
    lines: [
      'You and your coach. Your coach also sees your profile picture to confirm who is training.',
      'It is not sold or shared with anyone else. It is stored with our service providers (Supabase for data, Expo and Google Firebase for notifications).',
    ],
  },
  {
    icon: 'scale-balance',
    title: 'Your rights (RA 10173, Data Privacy Act)',
    lines: [
      'You can see, correct and export your data (Profile → Privacy and data → Export my data).',
      'You can withdraw your consent at any time (Profile → Withdraw participation). You then can no longer record sessions; ask your coach to delete your records.',
      'Your records are kept until your coach removes them.',
    ],
  },
];

const COACH_SECTIONS: Section[] = [
  {
    icon: 'account-outline',
    title: 'Your data',
    lines: [
      'Account details: name, username and email. Names and emails are stored masked.',
      'The sessions you create, and your approvals (profile pictures, identity checks).',
      'Your phone’s notification token, to send you live alerts about your athletes.',
    ],
  },
  {
    icon: 'account-group-outline',
    title: 'Athlete data you can see',
    lines: [
      'Your athletes’ full names, profile pictures, jersey numbers, gender and birthdate.',
      'Live and past session data: attendance, location at the venue, heart rate, movement load, readiness, and identity check results.',
      'Athletes agreed to share this with their coach only, for training, attendance and safety.',
    ],
  },
  {
    icon: 'shield-account-outline',
    title: 'Your responsibilities',
    lines: [
      'Use athlete data only for coaching, attendance and safety, never for anything else.',
      'Do not share names, photos, screenshots or exported files outside the coaching staff.',
      'Keep this phone locked. Store exported files securely and delete them when no longer needed.',
      'Report a lost phone or any data leak to your school / organization right away.',
    ],
  },
  {
    icon: 'scale-balance',
    title: 'Your rights (RA 10173, Data Privacy Act)',
    lines: [
      'You can see and correct your account details in Profile.',
      'You can withdraw your consent by signing out and asking the administrator to remove your account.',
      'Your data is stored with our service providers (Supabase for data, Expo and Google Firebase for notifications) and is not sold.',
    ],
  },
];

/** The notice's sections (also shown in coach registration, before the account is made). */
export function PrivacyNoticeSections({ role }: { role: ConsentRole }) {
  const theme = useTheme();
  return (
    <>
      {COPY[role].sections.map((s) => (
        <Surface key={s.title} style={[styles.card, { backgroundColor: theme.colors.elevation.level1 }]} elevation={0}>
          <View style={styles.cardHeader}>
            <Icon source={s.icon} size={20} color={theme.colors.primary} />
            <Text variant="titleSmall" style={{ fontWeight: '800', color: theme.colors.onSurface }}>
              {s.title}
            </Text>
          </View>
          {s.lines.map((line) => (
            <View key={line} style={styles.line}>
              <Text style={{ color: theme.colors.onSurfaceVariant }}>•</Text>
              <Text variant="bodySmall" style={[styles.lineText, { color: theme.colors.onSurfaceVariant }]}>
                {line}
              </Text>
            </View>
          ))}
        </Surface>
      ))}
    </>
  );
}

/** The two statements the user agrees to (same wording in registration and on this screen). */
export function consentStatements(role: ConsentRole): { agree: string; second: string } {
  return { agree: COPY[role].agree, second: COPY[role].second };
}

const COPY: Record<
  ConsentRole,
  { sections: Section[]; intro: string; agree: string; second: string; next: string; declineBody: string }
> = {
  athlete: {
    sections: ATHLETE_SECTIONS,
    intro: 'Before you pair your watch, here is what SmartLit records and why.',
    agree: 'I have read this and agree to SmartLit collecting and using my data as described.',
    second: 'I am 18 or older, or my parent / guardian has read this and also agrees.',
    next: '/athlete/device-check',
    declineBody:
      'SmartLit needs your consent to record training sessions. You will be signed out; you can sign in again whenever you are ready.',
  },
  coach: {
    sections: COACH_SECTIONS,
    intro: 'Before you manage athletes, here is what SmartLit records, what you can see, and how to protect it.',
    agree: 'I have read this and agree to SmartLit collecting and using my data as described.',
    second: 'I will keep my athletes’ personal data confidential and use it only for coaching, attendance and safety.',
    next: '/coach/home',
    declineBody:
      'Coaches must agree before seeing athlete data. You will be signed out; you can sign in again whenever you are ready.',
  },
};

export default function PrivacyConsentScreen({ role }: { role: ConsentRole }) {
  const copy = COPY[role];
  const theme = useTheme();
  const router = useRouter();
  const [agree, setAgree] = useState(false);
  const [adult, setAdult] = useState(false);
  const [saving, setSaving] = useState(false);

  const onAgree = async () => {
    setSaving(true);
    try {
      const userId = await consentUserId(role);
      if (!userId) {
        router.replace('/' as any);
        return;
      }
      // Athletes: 18+ or guardian agreed. Coaches: will keep athlete data confidential.
      await recordConsent(userId, adult, role);
      // Athletes continue to watch pairing (or Home if a watch is linked); coaches to Home
      router.replace(copy.next as any);
    } catch (err: any) {
      Alert.alert('Could not save', err?.message || 'Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const onDecline = () =>
    Alert.alert(
      'Without consent',
      copy.declineBody,
      [
        { text: 'Go back', style: 'cancel' },
        {
          text: 'Sign out',
          style: 'destructive',
          onPress: async () => {
            if (role === 'coach') await clearCoachLogin();
            await signOutOnThisPhone();
            router.replace('/' as any);
          },
        },
      ]
    );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.colors.background }]}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Icon source="shield-lock-outline" size={40} color={theme.colors.primary} />
          <Text variant="headlineSmall" style={[styles.title, { color: theme.colors.onBackground }]}>
            Your privacy
          </Text>
          <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, textAlign: 'center' }}>
            {copy.intro}
          </Text>
        </View>

        <PrivacyNoticeSections role={role} />

        <TouchableRipple onPress={() => setAgree((v) => !v)} style={styles.check}>
          <View style={styles.checkRow}>
            <Checkbox.Android status={agree ? 'checked' : 'unchecked'} onPress={() => setAgree((v) => !v)} />
            <Text variant="bodyMedium" style={[styles.checkText, { color: theme.colors.onSurface }]}>
              {copy.agree}
            </Text>
          </View>
        </TouchableRipple>
        <TouchableRipple onPress={() => setAdult((v) => !v)} style={styles.check}>
          <View style={styles.checkRow}>
            <Checkbox.Android status={adult ? 'checked' : 'unchecked'} onPress={() => setAdult((v) => !v)} />
            <Text variant="bodyMedium" style={[styles.checkText, { color: theme.colors.onSurface }]}>
              {copy.second}
            </Text>
          </View>
        </TouchableRipple>

        <Button
          mode="contained"
          onPress={onAgree}
          disabled={!agree || !adult || saving}
          loading={saving}
          style={styles.agree}
          contentStyle={{ height: 50 }}
        >
          Agree and continue
        </Button>
        <Button mode="text" onPress={onDecline} disabled={saving}>
          I don’t agree
        </Button>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: { padding: 16, paddingBottom: 32 },
  header: { alignItems: 'center', gap: 6, marginVertical: 16 },
  title: { fontWeight: '800' },
  card: { borderRadius: 16, padding: 14, marginBottom: 10 },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 },
  line: { flexDirection: 'row', gap: 6, marginTop: 4 },
  lineText: { flex: 1, lineHeight: 18 },
  check: { borderRadius: 12, marginTop: 6 },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingRight: 8 },
  checkText: { flex: 1 },
  agree: { marginTop: 16, borderRadius: 14 },
});
