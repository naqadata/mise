const { withAppBuildGradle } = require('@expo/config-plugins');

const MARKER_START = '// BEGIN MISE Android release signing';
const MARKER_END = '// END MISE Android release signing';
const DEPENDENCIES_BLOCK = '\ndependencies {';

function signingBlock() {
  return [
    MARKER_START,
    'def miseReleaseSigning = [',
    "    keystorePath: System.getenv('MISE_ANDROID_KEYSTORE_PATH'),",
    "    storePassword: System.getenv('MISE_ANDROID_STORE_PASSWORD'),",
    "    keyAlias: System.getenv('MISE_ANDROID_KEY_ALIAS'),",
    "    keyPassword: System.getenv('MISE_ANDROID_KEY_PASSWORD'),",
    ']',
    'def miseReleaseSigningMissing = miseReleaseSigning.findAll { key, value -> !value }',
    'gradle.taskGraph.whenReady { taskGraph ->',
    "    def miseReleaseTaskRequested = taskGraph.allTasks.any { it.name.toLowerCase().contains('release') }",
    '    if (miseReleaseTaskRequested && miseReleaseSigningMissing) {',
    "        throw new GradleException('Signed release builds require MISE_ANDROID_KEYSTORE_PATH, MISE_ANDROID_STORE_PASSWORD, MISE_ANDROID_KEY_ALIAS, and MISE_ANDROID_KEY_PASSWORD.')",
    '    }',
    '}',
    'if (!miseReleaseSigningMissing) {',
    "    android.signingConfigs.create('miseRelease') {",
    '        storeFile = file(miseReleaseSigning.keystorePath)',
    '        storePassword = miseReleaseSigning.storePassword',
    '        keyAlias = miseReleaseSigning.keyAlias',
    '        keyPassword = miseReleaseSigning.keyPassword',
    '    }',
    '    android.buildTypes.release.signingConfig = android.signingConfigs.miseRelease',
    '}',
    MARKER_END,
    '',
  ].join('\n');
}

module.exports = function withAndroidReleaseSigning(config) {
  return withAppBuildGradle(config, (mod) => {
    const contents = mod.modResults.contents;
    const block = signingBlock();
    const start = contents.indexOf(MARKER_START);
    const end = contents.indexOf(MARKER_END, start);

    if ((start === -1) !== (end === -1)) {
      throw new Error('Android release signing markers are incomplete in app/build.gradle.');
    }

    if (start !== -1) {
      mod.modResults.contents = `${contents.slice(0, start)}${block}${contents.slice(end + MARKER_END.length)}`;
      return mod;
    }

    const dependencyIndex = contents.indexOf(DEPENDENCIES_BLOCK);
    if (dependencyIndex === -1) {
      throw new Error('Could not locate the app/build.gradle dependencies block for release signing configuration.');
    }

    mod.modResults.contents = `${contents.slice(0, dependencyIndex)}\n${block}${contents.slice(dependencyIndex + 1)}`;
    return mod;
  });
};
