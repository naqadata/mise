# Kitchen timers

Mise keeps timer state in browser local storage under `mise.kitchenTimers.v1`. Each running timer stores an absolute end timestamp, so display updates and reloads do not accumulate countdown drift. Paused timers store their remaining duration. Timers are independent of recipe navigation and cook session resets.

Timer suggestions on structured recipe steps can start immediately or open the timer panel with the suggestion prefilled for adjustment. Manual timers remain available from the global timer panel for every recipe, including recipes without structured suggestions. A running or paused suggestion with the same recipe, step and suggestion ID is not duplicated by repeated taps.

Open tabs reconcile timer records by ID and latest update, and retain deletion tombstones so stale tabs do not restore cancelled or dismissed timers. Passive storage synchronization does not write unless it has a merged state that needs reconciliation.

The browser must remain open for a timer to update and play a sound. The user enables sound from the timer panel after a browser interaction. Browser suspension, background tabs, device lock and browser audio policy can delay or prevent alarms. On reload or resume, expired timers are shown as finished or missed and do not replay an old alarm. If local storage is unavailable, timers work in memory for the current page and are lost when it closes. Timer data stays in this browser profile and is not sent to the Mise API.
