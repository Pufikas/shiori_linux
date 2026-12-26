import { el } from "../dom.js";
import { invoke, pickFile } from "../tauri.js";
import { ask, call, openDialog, toast } from "../ui.js";
import { t } from "../i18n.js";

export const LAUNCHERS = {
  "": { label: "Normal" },
  le: { label: "Locale Emulator", exe: "LEProc.exe" },
  ntlea: { label: "NTLEA", exe: "ntleas.exe" },
};

export async function locateGame(key) {
  const path = await pickFile({
    title: "Locate the game's executable",
    filters: [{ name: "Programs", extensions: ["exe"] }],
  });
  if (!path) {
    return false;
  }
  await call("set_game_path", { key, path });
  return true;
}

export async function locateTool(launcher) {
  const tool = LAUNCHERS[launcher];
  const path = await pickFile({
    title: `Locate ${tool.exe} (${tool.label})`,
    filters: [{ name: tool.exe, extensions: ["exe"] }],
  });
  if (!path) {
    return false;
  }
  await call("set_tool_path", { launcher, path });
  return true;
}

export async function setUpTool(launcher) {
  if (launcher !== "le") {
    return locateTool(launcher);
  }
  const pick = await openDialog({
    title: "Locale Emulator",
    body: el(
      "p",
      { class: "muted" },
      "Shiori can download Locale Emulator for you (150 KB, from its official GitHub page). Or locate LEProc.exe if you already have it.",
    ),
    actions: [
      { label: "Cancel", kind: "secondary", value: null },
      { label: "Locate…", kind: "secondary", value: "locate" },
      { label: "Download", value: "download" },
    ],
  });
  if (pick === "locate") {
    return locateTool(launcher);
  }
  return pick === "download" && !!(await downloadLocaleEmulator());
}

export async function downloadLocaleEmulator() {
  toast("Downloading Locale Emulator…");
  try {
    const path = await call("install_locale_emulator");
    toast("Locale Emulator is ready ✓");
    return path;
  } catch {
    return "";
  }
}

async function findTool(launcher) {
  if (launcher === "le") {
    return setUpTool(launcher);
  }
  const tool = LAUNCHERS[launcher];
  const message = t("{tool} ({exe}) wasn't found. Locate it?", { tool: tool.label, exe: tool.exe });
  const locate = await ask("Play", message, { yes: "Locate…" });
  return locate && (await locateTool(launcher));
}

export async function playGame(key) {
  try {
    await invoke("play_game", { key });
    toast("Starting…");
  } catch (error) {
    await launchFailed(key, error);
  }
}

export async function createShortcut(key, name) {
  try {
    await invoke("create_shortcut", { key });
    toast(t("Shortcut to {name} added to your desktop", { name }));
  } catch (error) {
    if (error?.kind !== "GameMissing") {
      toast(t("Couldn't create the shortcut: {error}", { error: error?.detail || error }), {
        error: true,
      });
      return;
    }
    const locate = await ask(
      "Desktop shortcut",
      "This game's executable can't be found anymore (it may have moved or been uninstalled). Locate it?",
      { yes: "Locate…" },
    );
    if (locate && (await locateGame(key))) {
      await createShortcut(key, name);
    }
  }
}

async function launchFailed(key, error) {
  if (error?.kind === "GameMissing") {
    const locate = await ask(
      "Play",
      "This game's executable can't be found anymore (it may have moved or been uninstalled). Locate it?",
      { yes: "Locate…" },
    );
    if (locate && (await locateGame(key))) {
      await playGame(key);
    }
    return;
  }

  if (error?.kind === "ToolMissing") {
    if (await findTool(error.detail)) {
      await playGame(key);
    }
    return;
  }

  toast(t("Couldn't launch it: {error}", { error: error?.detail || error }), { error: true });
}
