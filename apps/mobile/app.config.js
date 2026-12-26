/**
 * app.json plus the build number and an optional local development variant.
 * scripts/release-mobile.sh sets DESK_BUILD_NUMBER; without these variables nothing changes.
 * @param {{ config: any }} context
 * @param {Record<string, string | undefined>} env
 */
module.exports = ({ config }, env = process.env) => {
  const variant = env.DESK_VARIANT;
  if (variant !== undefined && variant !== 'dev') {
    throw new Error(`Unknown DESK_VARIANT "${variant}"; use "dev" or leave it unset.`);
  }
  const number = env.DESK_BUILD_NUMBER;
  if (number && !/^[1-9]\d{0,8}$/.test(number)) {
    throw new Error(`DESK_BUILD_NUMBER must be a whole number, not "${number}".`);
  }
  const next = variant === 'dev' ? {
    ...config,
    name: 'Desk Dev',
    scheme: 'desk-dev',
    // Expo appends config.android.scheme to config.scheme, so list only the extra scheme here to avoid duplicates.
    android: { ...config.android, package: 'app.desk2.mobile.dev', scheme: 'desk' },
    ios: { ...config.ios, bundleIdentifier: 'app.desk2.mobile.dev' },
  } : config;
  if (!number) return next;
  return {
    ...next,
    android: { ...next.android, versionCode: Number(number) },
    ios: { ...next.ios, buildNumber: number },
  };
};
