# Decky Plugin - Download All

This is a simple decky plugin to add the download all functionality for starting all updates / downloads at once.

You can queue downloads from the decky menu, or press **Y** on Steam's Downloads page. The Y button uses the currently selected download mode, and its footer hint ("Queue N Downloads") only appears when there is something to queue. If other Steam clients are connected, Steam's own Y action on that page ("Change device") moves to **X**.

Supports 3 download modes:
1. All - Start all downloads, his will include unscheduled downloads.
2. Scheduled - Start all scheduled downloads, this excludes unscheduled downloads.
3. Scheduled with Size Limit - Same as scheduled, but will only start downloads up to a given configurable max size limit.

The downloader always schedules downloads below the existing active queue, ordered by size, smallest to largest first.

# Screenshots

<img width="1280" height="800" alt="image" src="https://raw.githubusercontent.com/bentemple/decky-download-all/main/assets/preview.png" />
