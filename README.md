# Decky Plugin - Download All

This is a simple decky plugin to add the download all functionality for starting all updates / downloads at once.

Currently it doesn't support injecting the button anywhere in the UI, but you can access the plugin from the decky menu and easily queue all downloads from there.

Supports 3 download modes:
1. All - Start all downloads, his will include unscheduled downloads.
2. Scheduled - Start all scheduled downloads, this excludes unscheduled downloads.
3. Scheduled with Size Limit - Same as scheduled, but will only start downloads up to a given configurable max size limit.

The downloader always schedules downloads below the existing active queue, ordered by size, smallest to largest first.

## Scheduled auto-queue (fork addition)
Optional, off by default. While the plugin is loaded (Gaming Mode), it checks once a minute and queues downloads using the selected download behavior:
- Interval in hours (1-24)
- Only on AC power
- Not while a game is running
- Optional time window (local time, may wrap over midnight, e.g. 23:00-05:00)

Note: it does not wake the device from sleep; it only runs while the device is awake.

# Screenshots

<img width="1280" height="800" alt="image" src="https://raw.githubusercontent.com/bentemple/decky-download-all/main/assets/preview.png" />
