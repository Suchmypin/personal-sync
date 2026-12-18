import { randomUUID } from 'expo-crypto';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import * as Sharing from 'expo-sharing';
import { fetch } from 'expo/fetch';
import { requireOptionalNativeModule } from 'expo';
import { MAX_FILE_BYTES, type FileEntry, type PendingFile, type Session } from '../../shared/sync';

type Picked = { uri: string; name: string };
const outbox = new Directory(Paths.document, 'personal-sync-outbox');
const received = new Directory(Paths.cache, 'received');
const fileClipboard = requireOptionalNativeModule<{
  copyFile(uri: string): Promise<void>;
  setServerTrust(address: string | null, pin: string | null): Promise<void>;
  uploadToPinnedServer(id: string, uri: string, url: string, headers: Record<string, string>): Promise<{ status: number; body: string }>;
  cancelUpload(id: string): Promise<void>;
}>('AttachmentClipboard');

export async function setServerTrust(address: string | null, pin: string | null) {
  if (!fileClipboard && pin) throw new Error('pinned_connection_unavailable');
  await fileClipboard?.setServerTrust(address, pin);
}
type Download = {
  controller: AbortController;
  listeners: Set<(progress: number) => void>;
  promise: Promise<File>;
};
const downloads = new Map<string, Download>();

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

export async function reserveFiles(items: Picked[]): Promise<{ accepted: PendingFile[]; rejected: number }> {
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
      await source.copy(copy);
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
  async upload(item: PendingFile, url: string, token: string, signal: AbortSignal, pinned?: boolean) {
    const file = new File(item.uri);
    if (!file.exists) return null;
    const headers = {
      Authorization: `Bearer ${token}`,
      'X-File-Name': encodeURIComponent(item.name),
    };
    if (pinned && fileClipboard) {
      signal.throwIfAborted();
      const id = randomUUID();
      const cancel = () => { void fileClipboard.cancelUpload(id); };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        return await fileClipboard.uploadToPinnedServer(id, file.uri, url, {
          ...headers, 'Content-Type': 'application/octet-stream',
        });
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    }
    return file.upload(url, {
      httpMethod: 'PUT',
      mimeType: 'application/octet-stream',
      headers,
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

export function clearReceivedFiles() {
  for (const download of downloads.values()) download.controller.abort();
  downloads.clear();
  if (received.exists) received.delete();
}

export function loadAttachment(
  session: Session,
  entry: FileEntry,
  onProgress?: (progress: number) => void,
) {
  const key = `${session.device_id}/${entry.id}`;
  let download = downloads.get(key);
  if (!download) {
    const controller = new AbortController();
    const listeners = new Set<(progress: number) => void>();
    const promise = downloadAttachment(session, entry, controller.signal, (progress) => {
      for (const report of listeners) report(progress);
    }).finally(() => {
      if (downloads.get(key)?.controller === controller) downloads.delete(key);
    });
    download = { controller, listeners, promise };
    downloads.set(key, download);
  }
  if (onProgress) download.listeners.add(onProgress);
  return download.promise;
}

async function downloadAttachment(
  session: Session,
  entry: FileEntry,
  signal: AbortSignal,
  onProgress: (progress: number) => void,
) {
  const dir = new Directory(received, entry.id);
  dir.create({ idempotent: true, intermediates: true });
  const file = new File(dir, entry.file_name);
  if (file.exists && file.size === entry.file_size) return file;
  const temporary = new File(dir, `.${randomUUID()}.download`);
  try {
    const response = await fetch(`${session.url}/v1/files/${entry.id}`, {
      headers: { Authorization: `Bearer ${session.token}` },
      redirect: 'error',
      signal,
    });
    if (!response.ok || !response.body) throw new Error('download_failed');
    if (signal.aborted) throw new Error('download_cancelled');
    temporary.create();
    let bytes = 0;
    let reported = 0;
    const reader = response.body.getReader();
    const writer = temporary.writableStream().getWriter();
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > entry.file_size) throw new Error('invalid_download_size');
        await writer.write(chunk.value);
        const progress = entry.file_size ? Math.floor(bytes * 100 / entry.file_size) : 100;
        if (progress - reported >= 5 || progress === 100) {
          reported = progress;
          onProgress(progress);
        }
      }
      await writer.close();
    } catch (error) {
      await Promise.allSettled([reader.cancel(), writer.abort()]);
      throw error;
    } finally {
      reader.releaseLock();
      writer.releaseLock();
    }
    if (signal.aborted) throw new Error('download_cancelled');
    if (temporary.size !== entry.file_size) throw new Error('incomplete_download');
    if (file.exists) file.delete();
    // The preview and share sheet must only receive a finalized file.
    temporary.moveSync(file);
  } catch (error) {
    if (temporary.exists) temporary.delete();
    throw error;
  }
  return file;
}

export async function openAttachment(file: File, action: 'preview' | 'copy' | 'share') {
  if (action === 'copy') {
    if (!fileClipboard) throw new Error('file_clipboard_unavailable');
    await fileClipboard.copyFile(file.uri);
    return;
  }
  if (action === 'preview' && await file.canPreview()) {
    await file.preview();
    return;
  }
  await Sharing.shareAsync(file.uri);
}
