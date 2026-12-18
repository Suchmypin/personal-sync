import * as SecureStore from 'expo-secure-store';
import { requireOptionalNativeModule } from 'expo';

const sessionKey = 'personal-sync-session';
const native = requireOptionalNativeModule<{
  sharedAppGroups: () => Promise<string[]>;
  reloadClipboardWidget: () => Promise<void>;
}>('AttachmentClipboard');

export async function publishShareSession(value: string | null): Promise<boolean> {
  const groups = await native?.sharedAppGroups().catch(() => []) ?? [];
  let succeeded = false;
  for (const accessGroup of groups) {
    const options: SecureStore.SecureStoreOptions = {
      accessGroup,
      keychainService: 'personalsync-shared-v1',
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    };
    try {
      if (value === null) await SecureStore.deleteItemAsync(sessionKey, options);
      else await SecureStore.setItemAsync(sessionKey, value, options);
      succeeded = true;
    } catch {
      // The app group container and the Keychain are checked independently by iOS.
    }
  }
  void native?.reloadClipboardWidget().catch(() => {});
  return succeeded;
}
