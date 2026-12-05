import React, { useEffect, useState } from 'react';
import { StyleSheet } from 'react-native';
import { Image } from 'expo-image';
import { Initials, Tone } from '@/components/ui/m3';

/**
 * An athlete's profile picture, or their initials when they have none (or it can't load).
 * Same size as Initials, so it fits any list row.
 */
export default function AthleteAvatar({
  name,
  photo,
  size = 40,
  tone = 'primary',
}: {
  name: string;
  photo?: string | null;
  size?: number;
  tone?: Tone;
}) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [photo]);
  if (!photo || broken) return <Initials name={name} size={size} tone={tone} />;
  return (
    <Image
      source={{ uri: photo }}
      style={[styles.photo, { width: size, height: size, borderRadius: size / 2 }]}
      contentFit="cover"
      transition={150}
      onError={() => setBroken(true)}
      accessibilityIgnoresInvertColors
    />
  );
}

const styles = StyleSheet.create({
  photo: { backgroundColor: 'transparent' },
});
