# Kitchen usability and screen wake

## Screen wake behavior

Cook mode offers an opt-in **Keep screen awake** control. When the browser grants the Screen Wake Lock API request, Mise reports that the lock is active for the visible tab. The choice exists only for the current cook-mode session; leaving or reloading cook mode releases the lock and does not persist the choice.

Browsers require a secure context and a visible document for a screen wake request. Browser or system policy can reject or revoke it, including when power-saving conditions apply. Mise releases the lock while the tab is hidden, requests a new lock when the tab becomes visible, and reports unsupported, denied, paused or interrupted states. The control does not guarantee that the screen stays awake after the browser, operating system or user revokes the lock.

## Device evidence

| Environment | Result | Scope and limits |
| --- | --- | --- |
| Desktop Chromium Playwright | Automated coverage | Opt-in, granted, release on hidden/exit, reacquire on visible, reload reset, denied and unsupported states. |
| Android Studio Pixel 10a emulator / Chrome | Passed on secure localhost | Real browser Wake Lock request was granted in portrait (411 × 789 CSS px) and landscape (about 869 × 279 CSS px). Exiting cook mode reset the opt-in, and both layouts had no horizontal overflow. The emulator's insecure host alias reported the documented unsupported state. This is emulator evidence, not physical-device acceptance. |
| Physical Android on the configured LAN origin | Not validated | MISE-58's physical-device portrait/landscape acceptance remains open until tested on actual hardware. |

The repository's LAN HTTP mode is not a secure context for ordinary Android hostnames or IP addresses, so Wake Lock is unavailable there. The app must report that state rather than imply that it can keep the device awake. Do not add public access or change deployment TLS as part of this ticket without separate owner authorization.

## Future native work

Native screen-awake controls and operating-system timer/alarm integration belong in the separately scoped MISE-13 mobile work. Browser Wake Lock and timer behavior do not provide guaranteed background or lock-screen alarms.
