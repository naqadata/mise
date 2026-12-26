const { withAndroidManifest, withDangerousMod } = require('@expo/config-plugins');
const fs = require('node:fs');
const path = require('node:path');

module.exports = function withNetworkSecurityConfig(config) {
  const rawOrigin = config.extra?.miseApiOrigin;
  let apiUrl;
  try { apiUrl = new URL(rawOrigin); } catch { throw new Error('Missing or invalid extra.miseApiOrigin; set EXPO_PUBLIC_MISE_API_ORIGIN.'); }
  config = withAndroidManifest(config, (mod) => {
    const app = mod.modResults.manifest.application?.[0];
    if (!app) throw new Error('Android application manifest entry is missing');
    app.$['android:networkSecurityConfig'] = '@xml/network_security_config';
    return mod;
  });
  return withDangerousMod(config, ['android', async (mod) => {
    const dir = path.join(mod.modRequest.platformProjectRoot, 'app/src/main/res/xml');
    fs.mkdirSync(dir, { recursive: true });
    const cookbookDomain = apiUrl.protocol === 'http:' ? `
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">${apiUrl.hostname}</domain>
  </domain-config>` : '';
    fs.writeFileSync(path.join(dir, 'network_security_config.xml'), `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false" />
  ${cookbookDomain}
</network-security-config>
`);
    const debugDir = path.join(mod.modRequest.platformProjectRoot, 'app/src/debug/res/xml');
    fs.mkdirSync(debugDir, { recursive: true });
    fs.writeFileSync(path.join(debugDir, 'network_security_config.xml'), `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <!-- Expo Metro serves the development bundle over the local LAN. This overlay is debug-only. -->
  <base-config cleartextTrafficPermitted="true" />
</network-security-config>
`);
    return mod;
  }]);
};
