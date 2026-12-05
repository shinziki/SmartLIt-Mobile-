import { Image } from 'expo-image';
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { Button, Icon, Surface, Text, useTheme } from 'react-native-paper';

import { getPendingPhotoRequests, PhotoChangeRequest, reviewPhotoRequest } from '@/lib/profilePhoto';

/**
 * Athletes' requests to change their profile picture. The picture is what face checks
 * compare with, so the coach checks the new one shows the same athlete before approving.
 * Renders nothing when there are none. `refreshKey` reloads the list.
 */
export default function PhotoRequestsCard({
  refreshKey,
  onReviewed,
}: {
  refreshKey?: number;
  /** A request was approved or declined (the athlete's picture may have changed) */
  onReviewed?: () => void;
}) {
  const theme = useTheme();
  const [requests, setRequests] = useState<PhotoChangeRequest[]>([]);
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = useCallback(() => {
    getPendingPhotoRequests().then(setRequests).catch(() => undefined);
  }, []);
  useEffect(load, [load, refreshKey]);

  const review = async (req: PhotoChangeRequest, approve: boolean) => {
    setBusyId(req.id);
    try {
      await reviewPhotoRequest(req.id, approve);
      setRequests((list) => list.filter((r) => r.id !== req.id));
      onReviewed?.();
    } catch (err: any) {
      Alert.alert('Could not save', err?.message || 'Please try again.');
    } finally {
      setBusyId(null);
    }
  };

  const confirmApprove = (req: PhotoChangeRequest) =>
    Alert.alert(
      'Approve new picture?',
      `Only approve if the new picture clearly shows ${req.athleteName}. Face checks will compare with it from now on.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Approve', onPress: () => review(req, true) },
      ]
    );

  if (requests.length === 0) return null;

  return (
    <Surface style={[styles.card, { backgroundColor: theme.colors.elevation.level2 }]} elevation={0}>
      <View style={styles.header}>
        <Icon source="account-switch-outline" size={18} color={theme.colors.primary} />
        <Text variant="titleSmall" style={{ fontWeight: '800', color: theme.colors.onSurface }}>
          Profile picture changes ({requests.length})
        </Text>
      </View>
      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 8 }}>
        Face checks compare athletes with their profile picture. Approve only if it’s the same person.
      </Text>
      {requests.map((req) => (
        <View key={req.id} style={[styles.item, { borderTopColor: theme.colors.outlineVariant }]}>
          <Text style={{ fontWeight: '700', color: theme.colors.onSurface }}>{req.athleteName}</Text>
          <View style={styles.photos}>
            <View style={styles.photoCol}>
              {req.currentUrl ? (
                <Image source={{ uri: req.currentUrl }} style={styles.photo} contentFit="cover" />
              ) : (
                <View style={[styles.photo, styles.noPhoto]}>
                  <Icon source="account" size={28} color="#94A3B8" />
                </View>
              )}
              <Text style={styles.caption}>Current</Text>
            </View>
            <Icon source="arrow-right" size={20} color={theme.colors.onSurfaceVariant} />
            <View style={styles.photoCol}>
              <Image source={{ uri: req.newUrl }} style={styles.photo} contentFit="cover" />
              <Text style={styles.caption}>New</Text>
            </View>
          </View>
          <View style={styles.actions}>
            <Button
              mode="outlined"
              compact
              disabled={busyId === req.id}
              onPress={() => review(req, false)}
              textColor="#B91C1C"
            >
              Reject
            </Button>
            <Button mode="contained" compact loading={busyId === req.id} disabled={busyId === req.id} onPress={() => confirmApprove(req)}>
              Approve
            </Button>
          </View>
        </View>
      ))}
    </Surface>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 16, padding: 14, marginBottom: 12 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 },
  item: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10, marginTop: 6 },
  photos: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 16, marginVertical: 8 },
  photoCol: { alignItems: 'center', gap: 4 },
  photo: { width: 84, height: 84, borderRadius: 42 },
  noPhoto: { backgroundColor: '#E2E8F0', alignItems: 'center', justifyContent: 'center' },
  caption: { fontSize: 11, color: '#64748B', fontWeight: '600' },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
});
