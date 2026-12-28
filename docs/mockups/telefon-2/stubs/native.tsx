// The modules of Expo and the phone that a browser does not have. Nothing here is drawn, but for the camera and the page.
import React from 'react';
import { View } from 'react-native-web';
import { iroh } from '../computer';

const kept = new Map<string, string>(Object.entries((window as any).__scene.kept ?? {}));
export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 'x';
export const getItemAsync = async (k: string) => kept.get(k) ?? null;
export const setItemAsync = async (k: string, v: string) => { kept.set(k, v); };
export const deleteItemAsync = async (k: string) => { kept.delete(k); };

export const requireNativeModule = (name: string) => { if (name === 'DeskIroh') return iroh; throw new Error(name); };
export const requireOptionalNativeModule = () => null;
export const registerRootComponent = () => {};
export const StatusBar = () => null;

export const randomUUID = () => '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, () => Math.floor(Math.random() * 16).toString(16));
export const getRandomBytes = (n: number) => crypto.getRandomValues(new Uint8Array(n));
export const getRandomBytesAsync = async (n: number) => getRandomBytes(n);
export const getRandomValues = <T extends ArrayBufferView>(a: T) => crypto.getRandomValues(a as any);
export const digestStringAsync = async () => '0'.repeat(64);
export const CryptoDigestAlgorithm = { SHA256: 'SHA-256' }, CryptoEncoding = { HEX: 'hex', BASE64: 'base64' };
export const digest = async () => new ArrayBuffer(32);

export const getStringAsync = async () => 'Przykładowy tekst';
export const setStringAsync = async () => true;
export const hasHardwareAsync = async () => true, isEnrolledAsync = async () => true, authenticateAsync = async () => ({ success: true });
export const SecurityLevel = { NONE: 0 }, getEnrolledLevelAsync = async () => 2;
export const isAvailableAsync = async () => true, shareAsync = async () => {};
export class File { uri = ''; exists = false; size = 0; bytes = async () => new Uint8Array(); write() {} delete() {} create() {} open() { return { readBytes: () => new Uint8Array(), close() {} }; } }
export class Directory extends File {}
export const Paths = { cache: '', document: '' };
export const getDocumentAsync = async () => ({ canceled: true, assets: null }), launchImageLibraryAsync = getDocumentAsync, launchCameraAsync = getDocumentAsync, requestCameraPermissionsAsync = async () => ({ granted: true });

const granted = async () => ({ granted: true, status: 'granted', canAskAgain: true, ios: {}, expires: 'never' });
export const getPermissionsAsync = granted, requestPermissionsAsync = granted;
const none = async () => null;
export const setNotificationHandler = () => {}, scheduleNotificationAsync = none, dismissNotificationAsync = none, dismissAllNotificationsAsync = none, setNotificationCategoryAsync = none, setNotificationChannelAsync = none, getNotificationChannelAsync = none;
export const getPresentedNotificationsAsync = async () => [], getLastNotificationResponseAsync = none, getLastNotificationResponse = () => null, clearLastNotificationResponseAsync = none, clearLastNotificationResponse = () => {}, getDevicePushTokenAsync = async () => ({ type: 'ios', data: 'x' });
export const addNotificationResponseReceivedListener = () => ({ remove() {} }), addNotificationReceivedListener = addNotificationResponseReceivedListener, addPushTokenListener = addNotificationResponseReceivedListener;
export const AndroidImportance = { MAX: 5, HIGH: 4, DEFAULT: 3 }, AndroidNotificationVisibility = { PRIVATE: 0, PUBLIC: 1, SECRET: -1 }, IosAuthorizationStatus = { AUTHORIZED: 2 }, SchedulableTriggerInputTypes = {}, DEFAULT_ACTION_IDENTIFIER = 'default';
export const AndroidAudioUsage = {}, AndroidAudioContentType = {}, PermissionStatus = { GRANTED: 'granted' };

export const useCameraPermissions = () => [{ granted: true, canAskAgain: true }, granted];
export const CameraView = () => <View style={{ flex: 1, backgroundColor: '#1b1b1d' }} />;
/** A page inside of the app: a mockup, a picture brought closer. */
export const WebView = ({ source, style }: any) => <View style={[{ flex: 1 }, style]}>{React.createElement('iframe', { srcDoc: source?.html ?? '', sandbox: 'allow-scripts', title: 'strona', style: { border: 0, width: '100%', height: '100%', background: '#fff' } })}</View>;
export const ExpoSpeechRecognitionModule = { isRecognitionAvailable: () => true, supportsOnDeviceRecognition: () => true, getPermissionsAsync: granted, requestPermissionsAsync: granted, requestMicrophonePermissionsAsync: granted, start: () => {}, stop: () => {}, abort: () => {}, addListener: () => ({ remove() {} }), getSupportedLocales: async () => ({ locales: ['pl-PL'], installedLocales: ['pl-PL'] }) };
export const speak = () => {}, stop = async () => {}, isSpeakingAsync = async () => false, getAvailableVoicesAsync = async () => [{ identifier: 'pl', language: 'pl-PL', name: 'Zosia', quality: 'Enhanced' }];
export const getAssetByID = () => null;
