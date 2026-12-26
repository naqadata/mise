const app = require('./app.json');

function getCookbookOrigin() {
  const value = process.env.EXPO_PUBLIC_MISE_API_ORIGIN;
  if (!value) throw new Error('EXPO_PUBLIC_MISE_API_ORIGIN is required. Copy .env.example to .env and set the trusted cookbook API origin.');
  let url;
  try { url = new URL(value); } catch { throw new Error('EXPO_PUBLIC_MISE_API_ORIGIN must be a valid absolute HTTP or HTTPS origin.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('EXPO_PUBLIC_MISE_API_ORIGIN must be an HTTP(S) origin without credentials, path, query, or fragment.');
  }
  return url.origin;
}

const miseApiOrigin = getCookbookOrigin();

module.exports = ({ config }) => ({
  ...config,
  ...app.expo,
  extra: { ...config.extra, miseApiOrigin },
});
