import { callable, definePlugin, toaster } from "@decky/api";
import {
  ButtonItem,
  PanelSection,
  PanelSectionRow,
  Router,
  SliderField,
  ToggleField,
} from "@decky/ui";
import { useState, useEffect, FC } from "react";
import { FaDownload, FaCheck } from "react-icons/fa";
import { logger } from "./logger";
// Set to true to show debug info in the UI
const DEBUG = false;

enum DownloadAPIFormat {
  Legacy,      // pre-SteamOS 3.8: callback is (unknown, DownloadItem[]), queue methods take only appid
  SteamOS38,  // SteamOS 3.8+: callback is (bIsInitial, { remote_client_id, item_data }[]), queue methods take appid + remote_client_id
}

// Minimal type for download items (based on actual runtime structure)
interface ProgressInfo {
  bytes_total: number;
  bytes_in_progress: number;
}

interface UpdateTypeInfo {
  has_update: boolean;
  completed_update: boolean;
  progress?: ProgressInfo[];
}

interface DownloadItem {
  appid: number;
  active: boolean;
  completed: boolean;
  paused: boolean;
  queue_index: number; // -1 if unscheduled, >= 0 if in queue
  deferred_time: number; // >0 if scheduled for later, 0 if not scheduled
  update_type_info?: UpdateTypeInfo[];
}

// Helper to get total bytes from nested structure (only pending updates)
const getTotalBytes = (d: DownloadItem): number => {
  let total = 0;
  for (const info of d.update_type_info || []) {
    if (info.has_update && !info.completed_update) {
      for (const prog of info.progress || []) {
        total += prog.bytes_total || 0;
      }
    }
  }
  return total;
};

type Mode = "all" | "scheduled" | "size-limit";

interface Settings {
  mode: Mode;
  maxSizeMB: number;
  // Scheduled auto-queue
  autoEnabled: boolean;
  intervalHours: number;
  acOnly: boolean;
  windowEnabled: boolean;
  windowStartHour: number; // 0-23, local time
  windowEndHour: number; // 0-23, local time; may be < start (wraps over midnight)
  skipWhileGame: boolean;
}

const STORAGE_KEY = "download-all-settings";
const DEFAULTS: Settings = {
  mode: "scheduled",
  maxSizeMB: 5000,
  autoEnabled: false,
  intervalHours: 6,
  acOnly: true,
  windowEnabled: false,
  windowStartHour: 23,
  windowEndHour: 5,
  skipWhileGame: true,
};
const LAST_RUN_KEY = "download-all-last-auto-run";

// Load/save settings from localStorage
const loadSettings = (): Settings => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored ? { ...DEFAULTS, ...JSON.parse(stored) } : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
};

const saveSettings = (settings: Settings) => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
};

// Shared state
let currentSettings = loadSettings();

const isUnqueued = (d: DownloadItem) => d.queue_index === -1;

// Shared download state, fed by a single registration made at plugin init
let latestDownloads: DownloadItem[] = [];
let apiFormat = DownloadAPIFormat.Legacy;
const listeners = new Set<(d: DownloadItem[]) => void>();

let lastSummary = "";
const onDownloadItems = (...args: any[]) => {
  // SteamOS 3.8+ format: (bIsInitial: boolean, items: { remote_client_id: string, item_data: DownloadItem[] }[])
  // Old Steam format: (bIsInitial: boolean, items: DownloadItem[])
  // Somewhat brittle split, but differentiate by checking if the array elements have the item_data property.
  const arr: any[] = Array.isArray(args[1]) ? args[1] : Array.isArray(args[0]) ? args[0] : [];
  let items: DownloadItem[];
  if (arr.length > 0 && arr[0].item_data !== undefined) {
    // SteamOS 3.8+ format: only include the local machine (remote_client_id "0")
    apiFormat = DownloadAPIFormat.SteamOS38;
    const localEntry = arr.find((entry: any) => entry.remote_client_id === "0");
    items = localEntry ? (localEntry.item_data as DownloadItem[]) : [];
  } else {
    // Legacy format: arr is already DownloadItem[]
    apiFormat = DownloadAPIFormat.Legacy;
    items = arr as DownloadItem[];
  }
  const pending = items.filter((d) => !d.completed);
  // Steam fires this every few seconds, so only log when the counts change
  const summary = `${items.length} total, ${pending.length} pending (${items.length - pending.length} completed)`;
  if (summary !== lastSummary) {
    lastSummary = summary;
    logger.info(`Downloads updated: ${summary}`);
  }
  latestDownloads = pending;
  listeners.forEach((l) => l(pending));
};

// Items that would be queued with the given settings
const getItemsToQueue = (downloads: DownloadItem[], settings: Settings): DownloadItem[] => {
  const items = downloads.filter(isUnqueued);
  if (settings.mode === "scheduled") {
    return items.filter((d) => d.deferred_time > 0);
  } else if (settings.mode === "size-limit") {
    const maxBytes = settings.maxSizeMB * 1024 * 1024;
    return items.filter((d) => d.deferred_time > 0 && getTotalBytes(d) <= maxBytes);
  }
  return items; // "all" mode
};

// Queue items (smallest first) behind the existing queue. Returns the number queued.
const queueDownloads = (downloads: DownloadItem[], settings: Settings, source: string): number => {
  const items = getItemsToQueue(downloads, settings);
  if (items.length === 0) return 0;
  logger.info(`Queue downloads (${source}): ${downloads.length} pending downloads, mode: ${settings.mode}`);

  // Sort smallest first
  items.sort((a, b) => getTotalBytes(a) - getTotalBytes(b));

  logger.info(`Queueing ${items.length} downloads (mode: ${settings.mode})`);
  for (let i = 0; i < items.length; i++) {
    const sizeMB = (getTotalBytes(items[i]) / (1024 * 1024)).toFixed(1);
    const name = window.appStore?.GetAppOverviewByAppID(items[i].appid)?.display_name ?? items[i].appid;
    logger.info(`  [${i + 1}] ${name} (${items[i].appid}), size=${sizeMB} MB`);
  }

  // Find the end of the current queue
  const maxQueueIndex = Math.max(...downloads.map((d) => d.queue_index), -1);

  // SteamOS 3.8+ queue methods take a remote_client_id as second arg ("0" = local machine).
  // Pre-3.8 methods take only the appid. Cast to any since the lib types are outdated.
  const dl = SteamClient.Downloads as any;
  logger.info(`QueueAppUpdate.length=${dl.QueueAppUpdate?.length}, SetQueueIndex.length=${dl.SetQueueIndex?.length}, ResumeAppUpdate.length=${dl.ResumeAppUpdate?.length}`);

  // Add items to queue, then position them (smallest first at end of existing queue)
  for (let i = 0; i < items.length; i++) {
    if (apiFormat === DownloadAPIFormat.SteamOS38) {
      dl.QueueAppUpdate(items[i].appid, "0");
      dl.SetQueueIndex(items[i].appid, maxQueueIndex + 1 + i, "0");
    } else {
      dl.QueueAppUpdate(items[i].appid);
      dl.SetQueueIndex(items[i].appid, maxQueueIndex + 1 + i);
    }
  }

  // Resume downloading if paused
  const resumeAppId = downloads.find((d) => d.queue_index === 0)?.appid ?? items[0].appid;
  if (apiFormat === DownloadAPIFormat.SteamOS38) {
    dl.ResumeAppUpdate(resumeAppId, "0");
  } else {
    dl.ResumeAppUpdate(resumeAppId);
  }
  return items.length;
};

// ---- Scheduled auto-queue ----

const isOnAC = callable<[], boolean>("is_on_ac");
const CHECK_INTERVAL_MS = 60_000;

const inWindow = (s: Settings, now: Date): boolean => {
  if (!s.windowEnabled) return true;
  const h = now.getHours();
  const { windowStartHour: a, windowEndHour: b } = s;
  if (a === b) return true;
  return a < b ? h >= a && h < b : h >= a || h < b;
};

const autoTick = async () => {
  const s = currentSettings;
  if (!s.autoEnabled) return;

  const last = Number(localStorage.getItem(LAST_RUN_KEY) ?? 0);
  if (Date.now() - last < s.intervalHours * 3600_000) return;
  if (!inWindow(s, new Date())) return;
  if (s.skipWhileGame && Router.MainRunningApp) return;
  if (s.acOnly) {
    try {
      if (!(await isOnAC())) return;
    } catch (e) {
      logger.warn(`AC check failed, skipping auto-queue: ${e}`);
      return;
    }
  }

  // Nothing to queue: keep retrying every tick (new updates may appear), don't burn the interval
  const n = queueDownloads(latestDownloads, s, "auto");
  if (n === 0) return;
  localStorage.setItem(LAST_RUN_KEY, String(Date.now()));
  toaster.toast({
    title: "Download All",
    body: `Auto-queued ${n} download${n !== 1 ? "s" : ""}`,
  });
};

// Main plugin UI in Quick Access Menu
const PluginContent: FC = () => {
  const [settings, setSettings] = useState(currentSettings);
  const [downloads, setDownloads] = useState<DownloadItem[]>(latestDownloads);

  const update = (partial: Partial<Settings>) => {
    const newSettings = { ...settings, ...partial };
    setSettings(newSettings);
    currentSettings = newSettings;
    saveSettings(newSettings);
  };

  useEffect(() => {
    listeners.add(setDownloads);
    return () => {
      listeners.delete(setDownloads);
    };
  }, []);

  const handleDownloadAll = () => {
    const n = queueDownloads(downloads, settings, "manual");
    toaster.toast({
      title: "Download All",
      body: n === 0 ? "No downloads to queue" : `Added ${n} downloads to queue (smallest first)`,
    });
  };

  const modeOptions: { label: string; data: Mode }[] = [
    { label: "All", data: "all" },
    { label: "Scheduled", data: "scheduled" },
    { label: "Scheduled With Size Limit", data: "size-limit" },
  ];

  const itemsToQueue = getItemsToQueue(downloads, settings);
  const alreadyQueued = downloads.filter((d) => d.queue_index >= 0).length;
  const ignoredCount = downloads.filter(isUnqueued).length - itemsToQueue.length;

  // Debug: show all downloads' actual data
  const debugInfo = downloads.length > 0 ? JSON.stringify(downloads, null, 1) : "none";

  return (
    <>
      <PanelSection>
        <PanelSectionRow>
          <ButtonItem
            layout="below"
            onClick={handleDownloadAll}
            disabled={itemsToQueue.length === 0}
          >
            <FaDownload style={{ marginRight: "8px" }} />
            Queue {itemsToQueue.length} Download{itemsToQueue.length !== 1 ? "s" : ""}
          </ButtonItem>
        </PanelSectionRow>
        {(alreadyQueued > 0 || ignoredCount > 0) && (
          <PanelSectionRow>
            <span style={{ fontSize: "12px", color: "#8b929a" }}>
              {alreadyQueued > 0 && `${alreadyQueued} Already Queued`}
              {alreadyQueued > 0 && ignoredCount > 0 && ", "}
              {ignoredCount > 0 && `${ignoredCount} Filtered Out by Download Behavior Configuration`}
            </span>
          </PanelSectionRow>
        )}
      </PanelSection>

      <PanelSection title="Download Behavior">
        {modeOptions.map((opt) => (
          <PanelSectionRow key={opt.data}>
            <ButtonItem
              layout="below"
              onClick={() => update({ mode: opt.data })}
            >
              {settings.mode === opt.data && <FaCheck style={{ marginRight: "8px" }} />}
              {opt.label}
            </ButtonItem>
          </PanelSectionRow>
        ))}

        {settings.mode === "size-limit" && (
          <PanelSectionRow>
            <SliderField
              label={`Max Size: ${settings.maxSizeMB} MB`}
              value={settings.maxSizeMB}
              min={100}
              max={10000}
              step={100}
              onChange={(v) => update({ maxSizeMB: v })}
            />
          </PanelSectionRow>
        )}
        {DEBUG && (
          <PanelSectionRow>
            <pre style={{ fontSize: "9px", color: "#8b929a", whiteSpace: "pre-wrap", wordBreak: "break-all", margin: 0 }}>
              {debugInfo}
            </pre>
          </PanelSectionRow>
        )}
      </PanelSection>

      <PanelSection title="Scheduled Auto-Queue">
        <PanelSectionRow>
          <ToggleField
            label="Enable"
            description="Periodically queues downloads using the behavior above"
            checked={settings.autoEnabled}
            onChange={(v) => update({ autoEnabled: v })}
          />
        </PanelSectionRow>
        {settings.autoEnabled && (
          <>
            <PanelSectionRow>
              <SliderField
                label={`Every ${settings.intervalHours} h`}
                value={settings.intervalHours}
                min={1}
                max={24}
                step={1}
                onChange={(v) => update({ intervalHours: v })}
              />
            </PanelSectionRow>
            <PanelSectionRow>
              <ToggleField
                label="Only on AC power"
                checked={settings.acOnly}
                onChange={(v) => update({ acOnly: v })}
              />
            </PanelSectionRow>
            <PanelSectionRow>
              <ToggleField
                label="Not while a game is running"
                checked={settings.skipWhileGame}
                onChange={(v) => update({ skipWhileGame: v })}
              />
            </PanelSectionRow>
            <PanelSectionRow>
              <ToggleField
                label="Only in time window"
                checked={settings.windowEnabled}
                onChange={(v) => update({ windowEnabled: v })}
              />
            </PanelSectionRow>
            {settings.windowEnabled && (
              <>
                <PanelSectionRow>
                  <SliderField
                    label={`From ${String(settings.windowStartHour).padStart(2, "0")}:00`}
                    value={settings.windowStartHour}
                    min={0}
                    max={23}
                    step={1}
                    onChange={(v) => update({ windowStartHour: v })}
                  />
                </PanelSectionRow>
                <PanelSectionRow>
                  <SliderField
                    label={`Until ${String(settings.windowEndHour).padStart(2, "0")}:00`}
                    value={settings.windowEndHour}
                    min={0}
                    max={23}
                    step={1}
                    onChange={(v) => update({ windowEndHour: v })}
                  />
                </PanelSectionRow>
              </>
            )}
          </>
        )}
      </PanelSection>
    </>
  );
};

// Plugin entry
export default definePlugin(() => {
  logger.info("Download All plugin initialized");
  // Single registration for the plugin lifetime so the scheduler works with the QAM closed
  const reg = SteamClient.Downloads.RegisterForDownloadItems(onDownloadItems);
  const timer = setInterval(() => {
    autoTick().catch((e) => logger.error(`Auto-queue failed: ${e}`));
  }, CHECK_INTERVAL_MS);
  return {
    onDismount() {
      clearInterval(timer);
      reg.unregister();
      listeners.clear();
    },
    name: "Download All Button",
    content: <PluginContent />,
    icon: <FaDownload />,
  };
});
