import { describe, expect, it } from 'vitest';
import { verifyApkEntries } from '../../../scripts/verify-android-apk.mjs';
describe('APK completeness', () => {
  const complete = ['assets/index.android.bundle', 'lib/arm64-v8a/libdesk_iroh_android.so', 'lib/x86_64/libdesk_iroh_android.so'];
  it('accepts a self-contained two-ABI package', () => expect(() => verifyApkEntries(complete)).not.toThrow());
  it.each(complete)('refuses release without %s', (missing) => {
    expect(() => verifyApkEntries(complete.filter((name) => name !== missing))).toThrow(missing);
  });
  it('allows the phone-only development build to contain just arm64', () => {
    const phone = complete.filter((name) => !name.includes('x86_64'));
    expect(() => verifyApkEntries(phone, { arm64Only: true })).not.toThrow();
    expect(() => verifyApkEntries(phone)).toThrow('lib/x86_64/libdesk_iroh_android.so');
    expect(() => verifyApkEntries(complete.filter((name) => !name.includes('arm64')), { arm64Only: true })).toThrow('lib/arm64-v8a/libdesk_iroh_android.so');
  });
});
