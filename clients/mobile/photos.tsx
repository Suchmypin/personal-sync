import { useContext, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import type { File } from 'expo-file-system';
import { ChevronLeft, Images } from 'lucide-react-native';
import type { FileEntry, Session } from '../../shared/sync';
import { openAttachment } from './files';
import { ThemeContext } from './theme';

export function isPhoto(entry: FileEntry) {
  return /\.(png|jpe?g|webp|gif|heic|heif|avif|bmp|tiff?)$/i.test(entry.file_name);
}

export function PhotoThumbnail({ entry, session }: { entry: FileEntry; session: Session }) {
  const { colors, styles } = useContext(ThemeContext);
  const [unavailable, setUnavailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [ratio, setRatio] = useState(4 / 3);
  return (
    <View style={[styles.photoThumbnail, !unavailable && { aspectRatio: ratio }]}>
      {unavailable ? <Images size={25} color={colors.muted} /> : (
        <>
          <Image
            source={{
              uri: `${session.url}/v1/files/${entry.id}`,
              headers: { Authorization: `Bearer ${session.token}` },
              cacheKey: `${session.url}/${session.device_id}/${entry.id}`,
            }}
            style={StyleSheet.absoluteFill}
            contentFit="contain"
            autoplay={false}
            onLoad={({ source: { width, height } }) => {
              if (width > 0 && height > 0) setRatio(Math.min(2.4, Math.max(0.9, width / height)));
              setLoading(false);
            }}
            onError={() => setUnavailable(true)}
          />
          {loading && <ActivityIndicator color={colors.accent} />}
        </>
      )}
    </View>
  );
}

export function PhotoViewer({ file, close, onFallbackError }: {
  file: File; close: () => void; onFallbackError: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [unavailable, setUnavailable] = useState(false);
  const [visible, setVisible] = useState(true);
  const systemPreview = useRef(false);

  function dismiss() {
    close();
    if (systemPreview.current) void openAttachment(file, 'preview').catch(onFallbackError);
  }

  return (
    <Modal visible={visible} animationType="fade" presentationStyle="fullScreen"
      onRequestClose={() => setVisible(false)} onDismiss={dismiss}>
      <SafeAreaProvider style={styles.photoScreen}>
        <SafeAreaView style={styles.photoScreen}>
          <StatusBar barStyle="light-content" />
          <View style={styles.photoHeader}>
            <Pressable accessibilityRole="button" onPress={() => setVisible(false)} style={styles.photoClose}>
              <ChevronLeft size={23} color="#fff" />
              <Text style={styles.photoTitle}>Назад</Text>
            </Pressable>
            <Text numberOfLines={1} style={styles.photoName}>{file.name}</Text>
          </View>
          <View style={styles.feed} onLayout={({ nativeEvent: { layout } }) => setSize({ width: layout.width, height: layout.height })}>
            {unavailable ? (
              <View style={styles.photoMessage}>
                <Text style={styles.photoTitle}>Не удалось открыть изображение</Text>
                <Pressable accessibilityRole="button" style={styles.photoClose} onPress={() => {
                  systemPreview.current = true;
                  setVisible(false);
                }}>
                  <Text style={styles.photoTitle}>Открыть в системном просмотре</Text>
                </Pressable>
              </View>
            ) : size.width > 0 && size.height > 0 && (
              <ScrollView
                centerContent
                maximumZoomScale={4}
                showsHorizontalScrollIndicator={false}
                showsVerticalScrollIndicator={false}
              >
                <Image source={file.uri} style={size} contentFit="contain"
                  accessible accessibilityLabel={file.name} onError={() => setUnavailable(true)} />
              </ScrollView>
            )}
          </View>
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}
