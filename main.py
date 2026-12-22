import glob
import os

import decky

decky.logger.info("main.py loaded")


class Plugin:
    async def log_from_ui(self, level: str, message: str) -> dict:
        """Log a message from the UI to the Decky log file."""
        log_func = getattr(decky.logger, level.lower(), decky.logger.info)
        log_func(f"[UI] {message}")
        return {"success": True}

    async def is_on_ac(self) -> bool:
        """True if any mains/USB-PD supply reports online (no supply info -> True, e.g. desktop)."""
        found = False
        for d in glob.glob("/sys/class/power_supply/*"):
            try:
                with open(os.path.join(d, "type")) as f:
                    t = f.read().strip()
                if t == "Battery":
                    continue
                found = True
                with open(os.path.join(d, "online")) as f:
                    if f.read().strip() == "1":
                        return True
            except OSError:
                continue
        return not found

    async def _main(self):
        decky.logger.info("Download All plugin loaded")

    async def _unload(self):
        decky.logger.info("Download All plugin unloaded")
