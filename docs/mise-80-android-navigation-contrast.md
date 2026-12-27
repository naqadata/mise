# MISE-80 Android navigation contrast

## Change

The app now sets Android system navigation-button appearance from the resolved Mise theme. The SDK 58 `expo-navigation-bar` config plugin disables Android's contrast scrim so the runtime can select dark buttons over the light app bar and light buttons over the dark app bar. System-following mode uses the effective system theme through the existing settings provider.

The native tab bar uses the Warm Sage action color for its selected indicator and the matching `onAction` color for the selected icon. Selected labels retain the action color; unselected icons and labels retain the muted color. The web client and navigation behavior are unchanged.

## Validation

| Area | Environment and method | Result |
| --- | --- | --- |
| Theme mapping | Focused Jest test for light/dark system-button mapping and selected indicator/icon contrast | Pass, 4 tests |
| Mobile types | `just mobile-typecheck` | Pass |
| Native configuration | Expo Android prebuild with the SDK 58 navigation-bar plugin; generated theme sets navigation contrast enforcement to false | Pass |
| Release-like install | Signed APK build; package, version and pinned certificate verified; installed with `adb install -r` over the existing Poco installation | Pass; app data retained |
| Physical UI | Poco X7 (`24095PCADG`), Android 16, HyperOS `V816`, build `BP2A.250605.031.A3`, three-button navigation | Pass: Recents, Home and Back are visible in light and dark themes. Library, Sessions, Timers and Settings selected states were inspected in both themes. System-following mode was also checked with Android night mode enabled. |
| Web | No web source or behavior changed | Not applicable |

ADB screenshots were captured and visually inspected for each tab/theme state. They remain in the local temporary directory rather than the repository because the screen captures include live cookbook content. The device's three-button navigation preference was left unchanged; gesture-navigation appearance was not checked.
