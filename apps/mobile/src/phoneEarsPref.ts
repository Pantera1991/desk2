import * as SecureStore from 'expo-secure-store';

const KEY = 'desk2.call.phoneEars';
let known: boolean | null = null;

/**
 * May this phone recognize speech in calls? On until the person switches it off.
 * When the setting cannot be read the answer is no: it could have been switched off, and the sound could leave the phone.
 */
export async function loadPhoneEars(): Promise<boolean> {
  if (known !== null) return known;
  try {
    const saved = (await SecureStore.getItemAsync(KEY)) !== '0';
    // A choice made while this was being read is newer.
    return (known ??= saved);
  } catch {
    return known ?? false;
  }
}

/** The next call goes by it at once. False: it could not be saved, so everything is as before. */
export async function savePhoneEars(on: boolean): Promise<boolean> {
  const before = known;
  known = on;
  try {
    await SecureStore.setItemAsync(KEY, on ? '1' : '0');
    return true;
  } catch {
    if (known === on) known = before;
    return false;
  }
}
