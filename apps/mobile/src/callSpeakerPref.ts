import * as SecureStore from 'expo-secure-store';

const KEY = 'desk2.call.ownSpeaker';

/**
 * Last speakerphone choice for manually opened "Mów do Desk" calls.
 * Defaults to `false` (earpiece / wired headset / Bluetooth like a regular phone call).
 * Incoming bot/agent calls ignore this preference and always start on the earpiece.
 */
export async function loadOwnCallSpeaker(): Promise<boolean> {
  try {
    return (await SecureStore.getItemAsync(KEY)) === '1';
  } catch {
    return false;
  }
}

export async function saveOwnCallSpeaker(speaker: boolean): Promise<void> {
  try {
    await SecureStore.setItemAsync(KEY, speaker ? '1' : '0');
  } catch {
    // Best-effort preference persistence.
  }
}
