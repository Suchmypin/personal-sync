import { useContext, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import type { File } from 'expo-file-system';
import { Images } from 'lucide-react-native';
import type { FileEntry, Session } from '../../shared/sync';
import { loadAttachment, openAttachment } from './files';
import { ThemeContext } from './theme';

export function isPhoto(entry: FileEntry) {
  return /\.(png|jpe?g|webp|gif|heic|heif|avif|bmp|tiff?)$/i.test(entry.file_name);
}

export function PhotoThumbnail({ entry, session, visible, online, reduceMotion }: {
  entry: FileEntry; session: Session; visible: boolean; online: boolean; reduceMotion: boolean;
}) {
  const { colors, styles } = useContext(ThemeContext);
  const [unavailable, setUnavailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [ratio, setRatio] = useState(4 / 3);
  const [uri, setUri] = useState<string>();

  useEffect(() => {
    if (!visible || uri) return;
    let active = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    setUnavailable(false);
    setLoading(true);
    function load(canRetry: boolean) {
      void loadAttachment(session, entry).then((file) => {
        if (active) setUri(file.uri);
      }).catch(() => {
        if (!active) return;
        if (canRetry) {
          retry = setTimeout(() => load(false), 900);
          return;
        }
        setUnavailable(true);
        setLoading(false);
      });
    }
    load(online);
    return () => {
      active = false;
      clearTimeout(retry);
    };
  }, [entry, session, visible, online, uri]);

  return (
    <View style={[styles.photoThumbnail, !unavailable && { aspectRatio: ratio }]}>
      {unavailable ? <Images size={25} color={colors.muted} /> : (
        <>
          {uri && <Image
            source={uri}
            style={styles.thumbnailImage}
            contentFit="contain"
            autoplay={false}
            transition={reduceMotion ? 0 : 140}
            onLoad={({ source: { width, height } }) => {
              if (width > 0 && height > 0) setRatio(Math.min(2.4, Math.max(0.9, width / height)));
              setLoading(false);
            }}
            onError={() => setUnavailable(true)}
          />}
          {visible && loading && (
            <View style={[StyleSheet.absoluteFill, styles.photoMessage]} pointerEvents="none">
              <ActivityIndicator color={colors.accent} />
            </View>
          )}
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
            <Text numberOfLines={1} style={styles.photoName}>{file.name}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Закрыть просмотр"
              onPress={() => setVisible(false)} style={styles.photoClose}>
              <Text style={styles.photoTitle}>Готово</Text>
            </Pressable>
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
