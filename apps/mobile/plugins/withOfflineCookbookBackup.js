const { withAndroidManifest, withDangerousMod } = require('@expo/config-plugins');
const fs = require('node:fs');
const path = require('node:path');

const RESOURCE_NAME = 'mise_cookbook_backup_rules';

module.exports = function withOfflineCookbookBackup(config) {
  config = withAndroidManifest(config, (mod) => {
    const app = mod.modResults.manifest.application?.[0];
    if (!app) throw new Error('Android application manifest entry is missing');
    app.$['android:fullBackupContent'] = `@xml/${RESOURCE_NAME}`;
    app.$['android:dataExtractionRules'] = `@xml/${RESOURCE_NAME}`;
    return mod;
  });

  return withDangerousMod(config, ['android', async (mod) => {
    const xmlDir = path.join(mod.modRequest.platformProjectRoot, 'app/src/main/res/xml');
    fs.mkdirSync(xmlDir, { recursive: true });
    fs.writeFileSync(path.join(xmlDir, `${RESOURCE_NAME}.xml`), `<?xml version="1.0" encoding="utf-8"?>
<full-backup-content>
  <exclude domain="file" path="mise-cookbook-cache/" />
</full-backup-content>
`);
    const xmlV31Dir = path.join(mod.modRequest.platformProjectRoot, 'app/src/main/res/xml-v31');
    fs.mkdirSync(xmlV31Dir, { recursive: true });
    fs.writeFileSync(path.join(xmlV31Dir, `${RESOURCE_NAME}.xml`), `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
  <cloud-backup>
    <exclude domain="file" path="mise-cookbook-cache/" />
  </cloud-backup>
  <device-transfer>
    <exclude domain="file" path="mise-cookbook-cache/" />
  </device-transfer>
</data-extraction-rules>
`);
    return mod;
  }]);
};
