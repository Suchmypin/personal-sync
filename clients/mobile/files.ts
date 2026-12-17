import { randomUUID } from 'expo-crypto';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import * as Sharing from 'expo-sharing';
import { fetch } from 'expo/fetch';
import { MAX_FILE_BYTES, type FileEntry, type PendingFile, type Session } from '../../shared/sync';

type Picked = { uri: string; name: string };
const outbox = new Directory(Paths.document, 'personal-sync-outbox');

export async function chooseDocuments(): Promise<Picked[]> {
  const result = await DocumentPicker.getDocumentAsync({
    copyToCacheDirectory: true,
    multiple: true,
  });
  return result.canceled ? [] : result.assets;
}

export async function choosePhotos(): Promise<Picked[]> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images', 'videos'],
    allowsMultipleSelection: true,
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
  });
  return result.canceled ? [] : result.assets.map((asset) => ({
    uri: asset.uri, name: asset.fileName ?? new File(asset.uri).name,
  }));
}

export function reserveFiles(items: Picked[]): { accepted: PendingFile[]; rejected: number } {
  const accepted: PendingFile[] = [];
  let rejected = 0;
  outbox.create({ idempotent: true, intermediates: true });
  for (const item of items) {
    const source = new File(item.uri);
    if (!source.exists || source.size > MAX_FILE_BYTES) {
      rejected++;
      continue;
    }
    const id = randomUUID();
    const copy = new File(outbox, id);
    try {
      source.copy(copy);
      const name = item.name.replace(/[\\/\x00-\x1F\x7F]/g, '_').trim() || 'Вложение';
      accepted.push({ id, name, uri: copy.uri });
    } catch {
      if (copy.exists) copy.delete();
      rejected++;
    }
  }
  return { accepted, rejected };
}

export const localFiles = {
  async upload(item: PendingFile, url: string, token: string, signal: AbortSignal) {
    const file = new File(item.uri);
    if (!file.exists) return null;
    return file.upload(url, {
      httpMethod: 'PUT',
      mimeType: 'application/octet-stream',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-File-Name': encodeURIComponent(item.name),
      },
      sessionType: 'foreground',
      signal,
    });
  },
  release(item: PendingFile) {
    try {
      const file = new File(item.uri);
      if (file.exists) file.delete();
    } catch {
      // Загрузка уже подтверждена сервером. Копию можно убрать при очистке данных.
    }
  },
};

export async function saveAttachment(session: Session, entry: FileEntry) {
  const dir = new Directory(Paths.cache, 'received', entry.id);
  dir.create({ idempotent: true, intermediates: true });
  const file = new File(dir, entry.file_name);
  try {
    if (!file.exists || file.size !== entry.file_size) {
      const response = await fetch(`${session.url}/v1/files/${entry.id}`, {
        headers: { Authorization: `Bearer ${session.token}` },
        redirect: 'error',
      });
      if (!response.ok || !response.body) throw new Error('download_failed');
      if (file.exists) file.delete();
      file.create();
      await response.body.pipeTo(file.writableStream());
      if (file.size !== entry.file_size) throw new Error('incomplete_download');
    }
  } catch (error) {
    if (file.exists) file.delete();
    throw error;
  }
  await Sharing.shareAsync(file.uri);
}
