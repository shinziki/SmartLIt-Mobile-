import { Image } from 'expo-image';
import React, { useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { Button, Icon, Text } from 'react-native-paper';

import { decideSupervision } from '@/lib/sessionService';

/**
 * An athlete took their watch off a second time, so their watch is locked until the coach
 * confirms the person wearing it is really them. Shows the profile picture (and jersey) to
 * compare with the person in front of the coach.
 */
export default function SupervisionRequestCard({
  sessionId,
  athleteId,
  name,
  jersey,
  photo,
  onDecided,
}: {
  sessionId: number;
  athleteId: number;
  name: string;
  jersey?: string;
  photo?: string;
  onDecided: () => void;
}) {
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);

  const decide = async (approve: boolean) => {
    setBusy(approve ? 'approve' : 'reject');
    const res = await decideSupervision(sessionId, athleteId, approve);
    setBusy(null);
    if (!res.success) Alert.alert('Could not save', res.message ?? 'Please try again.');
    onDecided();
  };

  const onReject = () =>
    Alert.alert(
      'Not them?',
      `${name}'s watch stays locked and the session is marked "wearer not verified" for review.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Not them', style: 'destructive', onPress: () => decide(false) },
      ]
    );

  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <Icon source="account-eye" size={18} color="#92400E" />
        <Text style={styles.headText}>Confirm who is wearing the watch</Text>
      </View>
      <View style={styles.body}>
        {photo ? (
          <Image source={{ uri: photo }} style={styles.photo} contentFit="cover" />
        ) : (
          <View style={[styles.photo, styles.noPhoto]}>
            <Icon source="account" size={36} color="#64748B" />
          </View>
        )}
        <View style={{ flex: 1 }}>
          <Text style={styles.name} numberOfLines={2}>
            {jersey ? `#${jersey} ` : ''}
            {name}
          </Text>
          <Text style={styles.detail}>
            Took the watch off a second time. Their watch is locked until you check it&apos;s them
            {jersey ? ' (face and jersey)' : ' (face)'}.
          </Text>
        </View>
      </View>
      <View style={styles.actions}>
        <Button
          mode="outlined"
          textColor="#B91C1C"
          style={styles.btn}
          onPress={onReject}
          disabled={busy !== null}
          loading={busy === 'reject'}
        >
          Not them
        </Button>
        <Button
          mode="contained"
          buttonColor="#166534"
          icon="check"
          style={styles.btn}
          onPress={() => decide(true)}
          disabled={busy !== null}
          loading={busy === 'approve'}
        >
          It&apos;s them
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#FEF3C7', borderRadius: 14, padding: 12, marginTop: 10, borderWidth: 1, borderColor: '#FCD34D' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  headText: { color: '#92400E', fontWeight: '800', fontSize: 13 },
  body: { flexDirection: 'row', gap: 12, marginTop: 10, alignItems: 'center' },
  photo: { width: 72, height: 72, borderRadius: 12 },
  noPhoto: { backgroundColor: '#E2E8F0', alignItems: 'center', justifyContent: 'center' },
  name: { color: '#1F2937', fontWeight: '800', fontSize: 16 },
  detail: { color: '#78350F', fontSize: 12, marginTop: 2 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 12 },
  btn: { flex: 1, borderRadius: 10 },
});
