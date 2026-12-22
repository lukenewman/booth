/**
 * Booth's desktop shell. Booth's own server (the SvelteKit production build)
 * runs inside this Bun process; the window is a Chromium view of it.
 */
import Electrobun, { ApplicationMenu, BrowserWindow, BuildConfig, PATHS, Updater, Utils } from "electrobun/main";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { installLog } from "../../src/lib/server/log/install";

const boothDir = join(PATHS.RESOURCES_FOLDER, "app", "booth");
const runtimeConfig = BuildConfig.getSync().runtime;
const testDataDir = runtimeConfig?.["testDataDir"];
const dataDir = typeof testDataDir === "string" ? testDataDir : join(homedir(), ".booth");
const settingsPath = join(dataDir, "settings.env");

// --- Settings ---------------------------------------------------------------
// The packaged app has no repo .env; its config lives beside the database.

mkdirSync(dataDir, { recursive: true });
if (!existsSync(settingsPath)) {
	copyFileSync(join(boothDir, "settings.env.example"), settingsPath);
}

for (const line of readFileSync(settingsPath, "utf8").split("\n")) {
	const match = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
	if (!match) continue;
	const value = match[2]!.replace(/^(["'])(.*)\1$/, "$2");
	// Empty means "not set": an empty ITUNES_XML_PATH must not count as configured.
	if (value) process.env[match[1]!] ??= value;
}

if (dataDir !== join(homedir(), ".booth")) {
	// Every folder Booth writes defaults to somewhere under ~/.booth; a test
	// build moves all of them, so nothing it does reaches the real library. After
	// the settings file, so a folder chosen in the app (saved there) still wins.
	process.env.BOOTH_DB_PATH ??= join(dataDir, "booth.db");
	process.env.BOOTH_BACKUP_PATH ??= join(dataDir, "backups");
	process.env.BOOTH_RECORDINGS_PATH ??= join(dataDir, "recordings");
	process.env.BOOTH_INBOX_PATH ??= join(dataDir, "Add to Library");
	// Booth's folder is only suggested, not set: setting it would count as the
	// user's choice and skip the first takeover's "where should it live" question.
	process.env.BOOTH_SUGGESTED_LIBRARY_PATH ??= join(dataDir, "Library");
	process.env.BOOTH_KEPT_ORIGINALS_PATH ??= join(dataDir, "kept-originals");
	process.env.BOOTH_MODELS_PATH ??= join(dataDir, "models");
	process.env.BOOTH_ARTWORK_PATH ??= join(dataDir, "artwork");
	process.env.BOOTH_ANALYSIS_PATH ??= join(dataDir, "analysis");
	process.env.BOOTH_PLAY_CACHE_PATH ??= join(dataDir, "play-cache");
}
// The sandbox reads the real Music library but must never drive Music.app.
if (runtimeConfig?.["sandbox"] === true) process.env.BOOTH_SANDBOX = "1";

// Where the server saves what's set in the app, the Discogs login included.
process.env.BOOTH_SETTINGS_PATH = settingsPath;

// --- Log --------------------------------------------------------------------
// Started before the server, which writes to it too; beside the database, as the
// server on its own has it (BOO-353). Nothing else keeps what the app prints.

const log = installLog({
	path: join(dirname(process.env.BOOTH_DB_PATH ?? join(dataDir, "booth.db")), "logs", "booth.log"),
	app: boothDir,
	says: "the desktop app",
	noteCrashes: true,
});
// Quitting ends the process from native code, which may skip its exit event.
Electrobun.events.on("before-quit", () => log.quit());

// --- Server -----------------------------------------------------------------

/** Booth's usual port, or the next free one if something else holds it. */
async function pickPort(preferred: number): Promise<number> {
	for (let port = preferred; port < preferred + 20; port++) {
		const free = await new Promise<boolean>((resolve) => {
			const probe = createServer()
				.once("error", () => resolve(false))
				.once("listening", () => probe.close(() => resolve(true)))
				.listen(port, "127.0.0.1");
		});
		if (free) return port;
	}
	throw new Error(`no free port in ${preferred}–${preferred + 19}`);
}

const port = await pickPort(Number(process.env.BOOTH_PORT ?? 4747));
process.env.PORT = String(port);
process.env.HOST = "127.0.0.1";
process.env.BOOTH_MIGRATIONS_DIR = join(boothDir, "migrations");
// Booth's own ffmpeg and ffprobe, so analysis and stick copies don't depend on Homebrew (BOO-248).
process.env.BOOTH_FFMPEG ??= join(boothDir, "bin", "ffmpeg");
process.env.BOOTH_FFPROBE ??= join(boothDir, "bin", "ffprobe");
// Reads the Music app's library live, so no export is needed (BOO-259).
process.env.BOOTH_MUSIC_HELPER ??= join(boothDir, "bin", "booth-music-library");

// The page asks the server about updates; the server asks us through this.
let pendingUpdate: { version: string } | null = null;
(globalThis as { __boothDesktop?: unknown }).__boothDesktop = { // shape: src/app.d.ts
	pendingUpdate: () => pendingUpdate,
	restartToUpdate: () => void Updater.applyUpdate(),
	titlebarDoubleClick: () => {
		// System Settings → Desktop & Dock → "Double-click a window's title bar to".
		const pref = Bun.spawnSync(["defaults", "read", "-g", "AppleActionOnDoubleClick"]).stdout.toString().trim();
		if (pref === "Minimize") win.minimize();
		else if (pref === "None" || pref === "Do Nothing") return;
		else if (win.isMaximized()) win.unmaximize();
		else win.maximize();
	},
	chooseMusicLibrary: async () => {
		const [path] = await Utils.openFileDialog({
			startingFolder: join(homedir(), "Music"),
			allowedFileTypes: "xml",
			canChooseDirectory: false,
			allowsMultipleSelection: false,
		});
		return path || null;
	},
	chooseRekordboxExport: async () => {
		const [path] = await Utils.openFileDialog({
			startingFolder: join(homedir(), "Documents"),
			allowedFileTypes: "xml",
			canChooseDirectory: false,
			allowsMultipleSelection: false,
		});
		return path || null;
	},
	relaunch: () => {
		// Open this app again a moment after it has quit (one copy runs at a time).
		const app = join(PATHS.RESOURCES_FOLDER, "..", "..");
		Bun.spawn(["/bin/sh", "-c", `sleep 1; /usr/bin/open "$0"`, app], { stdio: ["ignore", "ignore", "ignore"] }).unref();
		Utils.quit();
	},
};

await import(join(boothDir, "build", "index.js"));

// --- Window -----------------------------------------------------------------

ApplicationMenu.setApplicationMenu([
	{
		submenu: [
			{ role: "about" },
			{ label: "Check for Updates…", action: "check-updates" },
			{ label: "Open Settings File", action: "open-settings" },
			{ type: "separator" },
			{ role: "hide" },
			{ role: "hideOthers" },
			{ role: "showAll" },
			{ type: "separator" },
			// Our own item, not Electrobun's quit role: the role never quit on Cmd-Q.
			{ label: "Quit booth", action: "quit", accelerator: "CommandOrControl+Q" },
		],
	},
	{
		label: "Edit",
		submenu: [
			{ role: "undo" },
			{ role: "redo" },
			{ type: "separator" },
			{ role: "cut" },
			{ role: "copy" },
			{ role: "paste" },
			{ role: "selectAll" },
		],
	},
	{
		label: "View",
		submenu: [
			{ label: "Reload", action: "reload", accelerator: "CommandOrControl+R" },
			{ role: "toggleFullScreen" },
		],
	},
	{
		label: "Window",
		submenu: [{ role: "minimize" }, { role: "zoom" }, { role: "close" }],
	},
	{
		label: "Help",
		submenu: [{ label: "Send Feedback…", action: "feedback" }],
	},
]);

const url = `http://127.0.0.1:${port}/`;
const win = new BrowserWindow({
	title: "booth",
	url,
	frame: { width: 1280, height: 820 },
	// Booth draws its own title bar, which carries the update callout.
	titleBarStyle: "hiddenInset",
});

// Booth opens Discogs and YouTube links in a new tab; send those to the
// person's own browser rather than a bare Chromium window with no chrome.
// (The event fires at runtime but is missing from Electrobun's typed names.)
win.webview.on("new-window-open" as "dom-ready", (event) => {
	const detail = (event as { data?: { detail?: string | { url?: string } } }).data?.detail;
	const target = typeof detail === "string" ? detail : detail?.url;
	// Never Booth's own address: ⌘-click on an in-app link lands here too, and
	// a browser tab on the local server is not what anyone meant (BOO-280).
	if (target && /^https?:\/\//.test(target) && !target.startsWith(url)) Utils.openExternal(target);
});

ApplicationMenu.on("application-menu-clicked", (event) => {
	const action = (event as { data?: { action?: string } }).data?.action;
	if (action === "reload") win.webview.loadURL(url);
	if (action === "open-settings") Bun.spawn(["open", "-e", settingsPath]);
	if (action === "check-updates") void checkForUpdate(true);
	// The page's layout listens for it, so it works wherever in the app you are.
	if (action === "feedback") win.webview.executeJavascript('window.dispatchEvent(new CustomEvent("booth:feedback"))');
	if (action === "quit") Utils.quit();
});

// --- Updates ----------------------------------------------------------------
// Each release publishes update archives next to the installers. A newer one
// downloads in the background, then the page's title bar offers "Restart to
// Update"; nothing interrupts. Unapplied, it's offered again next launch.

let checking = false;

async function checkForUpdate(fromMenu = false): Promise<void> {
	if (checking) return;
	checking = true;
	try {
		const local = await Updater.getLocalInfo();
		if (local.channel === "dev") {
			if (fromMenu) await message("Updates are off in development builds.");
			return;
		}
		if (!pendingUpdate) {
			const check = await Updater.checkForUpdate();
			if (check.error) throw new Error(check.error);
			if (!check.updateAvailable) {
				if (fromMenu) await message(`booth ${local.version} is the latest version.`);
				return;
			}
			await Updater.downloadUpdate();
			const info = Updater.updateInfo();
			if (!info.updateReady) throw new Error(info.error || "the download didn't finish");
			pendingUpdate = { version: info.version };
		}
		if (fromMenu) {
			await message(`booth ${pendingUpdate.version} has downloaded. Use Restart to Update at the top of the window.`);
		}
	} catch (error) {
		console.error("[update]", error);
		if (fromMenu) await message(`Couldn't check for updates: ${(error as Error).message}`);
	} finally {
		checking = false;
	}
}

function message(text: string) {
	return Utils.showMessageBox({ type: "info", title: "booth", message: text, buttons: ["OK"] });
}

setTimeout(() => void checkForUpdate(), 10_000);
// Hourly, so an app left open notices a release the same evening (BOO-250); a check is one small fetch.
setInterval(() => void checkForUpdate(), 60 * 60 * 1000);
