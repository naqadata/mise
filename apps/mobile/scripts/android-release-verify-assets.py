"""Check the Expo/React Native release assets inside the APK ZIP."""

import sys
import zipfile


def verify(path):
    try:
        with zipfile.ZipFile(path) as apk:
            # RN's default bundleAssetName is index.android.bundle; Expo's
            # export:embed also supplies the runtime Expo app configuration.
            for name in ("assets/index.android.bundle", "assets/app.config"):
                entries = [entry for entry in apk.infolist() if entry.filename == name]
                if len(entries) != 1 or entries[0].file_size == 0:
                    raise ValueError(f"missing, empty, or duplicate {name}")
                # Reading checks the ZIP CRC as well as the entry's existence.
                with apk.open(entries[0]) as stream:
                    while stream.read(1024 * 1024):
                        pass
    except (OSError, zipfile.BadZipFile, RuntimeError, ValueError) as exc:
        raise ValueError(f"Release APK embedded assets invalid: {exc}") from exc


if __name__ == "__main__":
    try:
        verify(sys.argv[1])
    except (IndexError, ValueError) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
