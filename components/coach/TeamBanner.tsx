import { useCallback, useState } from 'react';
import { Alert, View } from 'react-native';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { useFocusEffect } from '@react-navigation/native';
import { Button, useTheme } from 'react-native-paper';
import { supabase } from '@/lib/supabase';

import BannerCrop from './BannerCrop';

type Banner = { path: string; uri: string; expires: number };
const cache = new Map<string, Banner>();

export default function TeamBanner({ teamId, editable = false }: { teamId: number; editable?: boolean }) {
  const theme = useTheme();
  const [image, setImage] = useState<Banner | null>(() => cache.get(teamId + '/banner') ?? null);
  const [version, setVersion] = useState(0);
  const [crop, setCrop] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [busy, setBusy] = useState(false);
  const path = teamId + '/banner';
  useFocusEffect(useCallback(() => {
    let active = true;
    async function refresh() {
      const cached = cache.get(path);
      if (cached && cached.expires > Date.now()) { if (active) setImage(cached); return; }
      const { data } = await supabase.storage.from('team-banners').createSignedUrl(path, 3600);
      if (active) {
        const entry = { path, uri: data?.signedUrl ? data.signedUrl + '&v=' + version : '', expires: Date.now() + (data ? 2400000 : 30000) };
        cache.set(path, entry);
        setImage(entry);
      }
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
      setCrop(picked.assets[0]);
    } catch (error) {
      Alert.alert('Could not update banner', error instanceof Error ? error.message : 'Please try again.');
    } finally { setBusy(false); }
  }

  async function save(uri: string) {
    const body = await (await fetch(uri)).arrayBuffer();
    const { error } = await supabase.storage.from('team-banners').upload(path, body, { contentType: 'image/jpeg', upsert: true, cacheControl: '0' });
    if (error) throw new Error(error.message);
    cache.delete(path);
    setVersion(Date.now());
    setCrop(null);
  }

  return <View>
    {crop && <BannerCrop asset={crop} onApply={save} onCancel={() => setCrop(null)} />}
    <View style={{ aspectRatio: 3, width: '100%', borderRadius: 12, overflow: 'hidden', backgroundColor: theme.colors.surfaceVariant }}>
      {image?.path === path && !!image.uri && <Image source={{ uri: image.uri }} style={{ flex: 1 }} contentFit="cover" />}
    </View>
    {editable && <Button disabled={busy} loading={busy} onPress={upload}>Change banner</Button>}
  </View>;
}
