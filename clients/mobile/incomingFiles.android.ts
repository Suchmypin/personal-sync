import { useIncomingShare } from 'expo-sharing';

export function useIncomingFiles() {
  const incoming = useIncomingShare();
  return {
    files: incoming.resolvedSharedPayloads.flatMap((item) =>
      item.contentUri?.startsWith('file://') && item.contentType !== 'website'
        ? [{ uri: item.contentUri, name: item.originalName || 'Вложение' }]
        : []),
    clear: incoming.clearSharedPayloads,
  };
}
