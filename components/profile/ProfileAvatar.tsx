import {
  getPhotoLockStatus,
  pickAndUploadProfilePhoto,
  removeProfilePhoto,
  requestProfilePhotoChange,
} from '@/lib/profilePhoto';
import React, { useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { ActivityIndicator, Avatar, IconButton, TouchableRipple, useTheme } from 'react-native-paper';

/**
 * Avatar that shows the user's photo (or initials) and lets them change/remove it.
 * For athletes (`athlete` set) the photo is what face checks compare with: it must show
 * one clear face, and once it's been used it is locked: changes go to the coach.
 */
export default function ProfileAvatar({
  userId,
  initials,
  photoUrl,
  onChange,
  size = 72,
  athlete,
  onNeedSignIn,
}: {
  userId: string | null;
  initials: string;
  photoUrl: string | null;
  onChange: (url: string | null) => void;
  size?: number;
  /** Set for athletes: face-check rules apply */
  athlete?: { id: number | null; name: string };
  /** Called when there's no Supabase login yet, so the photo can't be saved */
  onNeedSignIn?: () => void;
}) {
  const theme = useTheme();
  const [busy, setBusy] = useState(false);

  const choose = async () => {
    if (!userId) return;
    setBusy(true);
    try {
      const url = await pickAndUploadProfilePhoto(userId, { requireSingleFace: !!athlete });
      if (url) onChange(url);
    } catch (err: any) {
      Alert.alert('Could not update photo', err?.message || 'Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!userId) return;
    setBusy(true);
    try {
      await removeProfilePhoto(userId);
      onChange(null);
    } catch (err: any) {
      Alert.alert('Could not remove photo', err?.message || 'Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const requestChange = async () => {
    if (!userId || !athlete) return;
    setBusy(true);
    try {
      const sent = await requestProfilePhotoChange(userId, athlete);
      if (sent) {
        Alert.alert(
          'Sent to your coach',
          'Your new profile picture will be used once your coach approves it. Until then face checks use your current picture.'
        );
      }
    } catch (err: any) {
      Alert.alert('Could not send photo', err?.message || 'Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const openMenu = async () => {
    if (busy) return;
    if (!userId) {
      if (onNeedSignIn) {
        Alert.alert('Sign in again', 'Sign in once more to change your profile picture.', [
          { text: 'Not now', style: 'cancel' },
          { text: 'Sign in', onPress: onNeedSignIn },
        ]);
      }
      return;
    }
    if (athlete && userId && photoUrl) {
      let status = { locked: false, pendingRequest: false };
      try {
        status = await getPhotoLockStatus(userId);
      } catch {}
      if (status.locked) {
        Alert.alert(
          'Profile picture locked',
          status.pendingRequest
            ? 'Your coach is reviewing the new picture you sent. Face checks use your current picture until then.'
            : 'Face checks compare your face with this picture, so only your coach can change it. Send a new photo of your face for approval?',
          status.pendingRequest
            ? [{ text: 'OK' }]
            : [
                { text: 'Send new photo', onPress: requestChange },
                { text: 'Cancel', style: 'cancel' },
              ]
        );
        return;
      }
    }
    if (!photoUrl) return void choose();
    Alert.alert('Profile photo', undefined, [
      { text: 'Choose new photo', onPress: choose },
      { text: 'Remove photo', style: 'destructive', onPress: remove },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  return (
    <TouchableRipple
      onPress={openMenu}
      borderless
      style={{ borderRadius: size / 2 }}
      accessibilityLabel="Change profile photo"
    >
      <View style={{ width: size, height: size }}>
        {photoUrl ? (
          <Avatar.Image size={size} source={{ uri: photoUrl }} />
        ) : (
          <Avatar.Text
            size={size}
            label={initials}
            style={{ backgroundColor: theme.colors.primary }}
            color={theme.colors.onPrimary}
            labelStyle={{ fontWeight: '700', fontSize: size / 3 }}
          />
        )}
        {busy ? (
          <View style={[styles.overlay, { borderRadius: size / 2 }]}>
            <ActivityIndicator color="#fff" />
          </View>
        ) : (
          <IconButton
            icon="camera"
            size={14}
            mode="contained"
            containerColor={theme.colors.surface}
            iconColor={theme.colors.primary}
            style={styles.badge}
            onPress={openMenu}
          />
        )}
      </View>
    </TouchableRipple>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: { position: 'absolute', right: -8, bottom: -8, margin: 0, width: 28, height: 28 },
});

