import React from 'react';
import { StyleSheet } from 'react-native';
import { useTheme } from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import AthleteDetailView from '@/components/coach/AthleteDetailView';

/**
 * Full-screen athlete details, kept for links that still open this route. Coach screens
 * open the same details in the centred pop-up instead (openAthleteDetail).
 */
export default function AthleteDetailScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { id, name, jersey, teamId, photo } = useLocalSearchParams<{ id: string; name?: string; jersey?: string; teamId?: string; photo?: string }>();
  return (
    <SafeAreaView edges={['top']} style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
      <AthleteDetailView id={id} name={name} jersey={jersey} teamId={Number(teamId) || undefined} photo={photo} mode="screen" onClose={() => router.back()} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
});
