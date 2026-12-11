import { useState } from 'react';
import { Modal, View, useWindowDimensions } from 'react-native';
import { Button, Text, useTheme } from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import type { ImagePickerAsset } from 'expo-image-picker';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';

type Props = { asset: ImagePickerAsset; onCancel: () => void; onApply: (uri: string) => Promise<void> };

export default function BannerCrop({ asset, onApply, onCancel }: Props) {
  const theme = useTheme();
  const { width, height } = useWindowDimensions();
  const [zoom, setZoom] = useState(1);
  const [x, setX] = useState(0.5);
  const [y, setY] = useState(0.5);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const frame = Math.min(width - 32, 720, height);
  const cropHeight = Math.max(1, Math.floor(Math.min(asset.height, asset.width / 3) / zoom));
  const cropWidth = Math.min(asset.width, 3 * cropHeight);
  const originX = Math.round((asset.width - cropWidth) * x);
  const originY = Math.round((asset.height - cropHeight) * y);
  const scale = frame / cropWidth;
  async function apply() {
    setBusy(true);
    try {
      const image = await manipulateAsync(asset.uri, [
        { crop: { originX, originY, width: cropWidth, height: cropHeight } },
        { resize: { width: Math.min(1200, cropWidth) } },
      ], { compress: 0.85, format: SaveFormat.JPEG });
      await onApply(image.uri);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save banner.');
    } finally { setBusy(false); }
  }
  function controls(label: string, value: number, min: number, max: number, step: number, set: (n: number) => void) {
    return <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      <Button accessibilityLabel={'Decrease ' + label} disabled={busy || value <= min} onPress={() => set(Math.max(min, value - step))}>−</Button>
      <Text>{label} {Math.round(value * 100)}%</Text>
      <Button accessibilityLabel={'Increase ' + label} disabled={busy || value >= max} onPress={() => set(Math.min(max, value + step))}>+</Button>
    </View>;
  }
  return <Modal animationType="slide" onRequestClose={() => { if (!busy) onCancel(); }}>
    <SafeAreaView style={{ flex: 1, padding: 16, backgroundColor: theme.colors.background }}>
      <Text variant="titleLarge">Adjust team banner</Text>
      <View style={{ width: frame, height: frame / 3, alignSelf: 'center', overflow: 'hidden', marginVertical: 12 }}>
        <Image source={{uri: asset.uri}} contentFit="fill" style={{position: 'absolute', left: -originX * scale, top: -originY * scale, width: asset.width * scale, height: asset.height * scale}} />
      </View>
      {controls('Zoom', zoom, 1, 3, 0.25, setZoom)}
      {controls('Horizontal position', x, 0, 1, 0.1, setX)}
      {controls('Vertical position', y, 0, 1, 0.1, setY)}
      {error ? <Text>{error}</Text> : null}
      <Button mode="contained" disabled={busy} loading={busy} onPress={apply}>Apply and upload</Button>
      <Button disabled={busy} onPress={onCancel}>Cancel</Button>
    </SafeAreaView>
  </Modal>;
}
