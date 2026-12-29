# MISE-91 recipe detail behavior

Android recipe detail uses chooser-only JSON sharing. Expo Sharing does not choose a receiving package, and the prior MISE-69 device investigation found that a ChatGPT launch without a readable attachment is not a successful handoff. This change keeps the known working share sheet and labels the action “Share recipe”; it does not claim direct ChatGPT delivery.

Native permanent deletion is available only while the cookbook service is reachable. The app sends the revision shown on the detail screen as a quoted `If-Match`, requires explicit permanent-delete confirmation, and removes the deleted ID from offline fallback data. It clears that recipe's saved cooking session and selected method, and removes its local favorite reference when favorite storage is writable. Existing web detail keeps its local Edit, print, duplicate and export actions; on narrow web it adds a one-tap Play action and retains Delete recipe in More.

Direct ChatGPT attachment readability for a signed release APK, and final visual/accessibility inspection on a physical Android device, remain device checks for this change.
