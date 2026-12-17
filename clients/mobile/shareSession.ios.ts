import { applicationId } from 'expo-application';
import * as SecureStore from 'expo-secure-store';
import { requireOptionalNativeModule } from 'expo';

const group = 'group.app.personalsync.shared';
const sessionKey = 'personal-sync-session';
const native = requireOptionalNativeModule<{ reloadClipboardWidget?: () => Promise<void> }>('AttachmentClipboard');

export async function publishShareSession(value: string | null): Promise<boolean> {
  const team = applicationId?.split('.').find((component) => /^[A-Z0-9]{10}$/.test(component));
  const groups = team ? [`${group}.${team}`, group] : [group];
  for (const accessGroup of groups) {
    const options: SecureStore.SecureStoreOptions = {
      accessGroup,
      keychainService: 'personalsync-shared-v1',
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    };
    try {
      if (value === null) await SecureStore.deleteItemAsync(sessionKey, options);
      else await SecureStore.setItemAsync(sessionKey, value, options);
      void native?.reloadClipboardWidget?.().catch(() => {});
      return true;
    } catch {
      // SideStore добавляет идентификатор команды. Обычная подпись сохраняет исходную группу.
    }
  }
  return false;
}
