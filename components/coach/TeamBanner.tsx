import { useCallback, useState } from 'react';
import { Alert, View } from 'react-native';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { useFocusEffect } from '@react-navigation/native';
import { Button, useTheme } from 'react-native-paper';
import { supabase } from '@/lib/supabase';

export default function TeamBanner({ teamId, editable = false }: { teamId: number; editable?: boolean }) {
  const theme = useTheme();
  const [image, setImage] = useState<{ path: string; uri: string } | null>(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const path = teamId + '/banner';
  useFocusEffect(useCallback(() => {
    let active = true;
    async function refresh() {
      const { data } = await supabase.storage.from('team-banners').createSignedUrl(path, 3600);
      if (active) setImage(data?.signedUrl ? { path, uri: data.signedUrl + '&v=' + version } : null);
    }
    refresh();
    const timer = setInterval(refresh, 45 * 60000);
    return () => { active = false; clearInterval(timer); };
  }, [path, version]));

  async function upload() {
    setBusy(true);
    try {
      const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.85 });
      if (picked.canceled) return;
      const asset = picked.assets[0];
      const response = await fetch(asset.uri);
      const contentType = asset.mimeType || response.headers.get('content-type') || '';
      const body = await response.arrayBuffer();
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(contentType) || body.byteLength > 5242880)
        throw new Error('Choose a JPG, PNG, or WebP image up to 5 MB.');
      const { error } = await supabase.storage.from('team-banners').upload(path, body, { contentType, upsert: true, cacheControl: '0' });
      if (error) throw error;
      setVersion(Date.now());
    } catch (error) {
      Alert.alert('Could not update banner', error instanceof Error ? error.message : 'Please try again.');
    } finally { setBusy(false); }
  }

  return <View>
    <View style={{ height: 110, borderRadius: 12, overflow: 'hidden', backgroundColor: theme.colors.surfaceVariant }}>
      {image?.path === path && <Image source={{ uri: image.uri }} style={{ flex: 1 }} contentFit="cover" />}
    </View>
    {editable && <Button disabled={busy} loading={busy} onPress={upload}>Change banner</Button>}
  </View>;
}
