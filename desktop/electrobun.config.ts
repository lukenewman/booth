import type { ElectrobunConfig } from "electrobun";

// BOOTH_VERSION comes from the release tag (v0.1.0 → 0.1.0); local builds are 0.0.0.
const version = (process.env.BOOTH_VERSION ?? "0.0.0").replace(/^v/, "");

// BOOTH_SANDBOX=1 makes "booth-sandbox": its own app identity (so it runs beside
// booth.app and keeps its own browser storage), its own data folder, and
// hand-over to Music turned off. `bun scripts/sandbox.ts build` sets it.
const sandbox = process.env.BOOTH_SANDBOX === "1";
const testDataDir = process.env.BOOTH_TEST_DATA_DIR;
if (sandbox && !testDataDir) throw new Error("a sandbox build needs BOOTH_TEST_DATA_DIR");

export default {
	app: {
		name: sandbox ? "booth-sandbox" : "booth",
		identifier: sandbox ? "com.lukenewman.booth.sandbox" : "com.lukenewman.booth",
		version,
	},
	build: {
		// Bun, not Electrobun's default runtime: Booth's server needs bun:sqlite
		// and runs inside this process.
		mainProcess: "bun",
		bun: { entrypoint: "src/main.ts" },
		copy: { booth: "booth" },
		mac: {
			// Chromium, not the system WebView: WKWebView never resolves
			// getUserMedia here, which kills recording and the barcode scanner.
			bundleCEF: true,
			defaultRenderer: "cef",
			codesign: false,
			icons: "icon.iconset",
			entitlements: {
				"com.apple.security.device.camera": "booth uses the camera to scan record barcodes.",
				"com.apple.security.device.audio-input": "booth records vinyl from your audio interface.",
				// Hand-over points the Music app at Booth's copies by AppleScript.
				"com.apple.security.automation.apple-events": "booth points the Music app at the files it manages when you hand a release over.",
			},
		},
	},
	scripts: {
		postBuild: "scripts/sign.ts",
		postWrap: "scripts/sign.ts",
	},
	runtime: {
		exitOnLastWindowClosed: true,
		// Test builds only: pins all of Booth's data to this folder. It has to be
		// baked in, because the relaunch after a self-update drops the environment.
		...(testDataDir ? { testDataDir } : {}),
		...(sandbox ? { sandbox: true } : {}),
	},
	release: {
		// The updater fetches <baseUrl>/<flat artifact name>, which is exactly
		// how GitHub serves the newest release's assets.
		baseUrl: process.env.BOOTH_RELEASE_BASE_URL ?? "https://github.com/lukenewman/booth/releases/latest/download",
		generatePatch: false,
	},
} satisfies ElectrobunConfig;
