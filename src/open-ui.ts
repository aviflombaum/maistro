import { packaged, contents } from "./runtime.ts";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const NATIVE_APP_CANDIDATES = [
  join(homedir(), "Applications", "mAIstro.app"),
  "/Applications/mAIstro.app",
];

/**
 * Returns the installed mAIstro.app bundle path if present on macOS,
 * or null if the native app shell is not installed (or browser mode is forced).
 */
export function findNativeAppPath(): string | null {
  if (process.platform !== "darwin") return null;
  if (process.env.MAISTRO_BROWSER === "1") return null;
  if (packaged) return join(contents, "..");
  for (const candidate of NATIVE_APP_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Wraps a local mAIstro HTTP URL into a maistro:// deep link so LaunchServices
 * focuses the running mAIstro.app window and navigates in-place.
 */
export function toMaistroDeepLink(httpUrl: string, opts?: { background?: boolean }): string {
  const base = `maistro://open?url=${encodeURIComponent(httpUrl)}`;
  return opts?.background ? `${base}&bg=1` : base;
}

/**
 * Builds the /usr/bin/open command args to open a mAIstro UI URL,
 * preferring the native mAIstro.app shell when installed.
 * Pass `{ background: true }` (`open -g`) for passive `show` boards so they never steal keyboard focus.
 */
export function buildOpenUiArgs(httpUrl: string, opts?: { background?: boolean }): string[] {
  const bgFlag = opts?.background ? ["-g"] : [];
  const appPath = findNativeAppPath();
  if (appPath) {
    return [...bgFlag, "-a", appPath, toMaistroDeepLink(httpUrl, opts)];
  }
  return [...bgFlag, httpUrl];
}

/**
 * Returns the URL to pass to terminal-notifier `-open`, preferring maistro://
 * when the native app is installed so clicking a notification focuses mAIstro.app.
 */
export function resolveNotificationOpenUrl(httpUrl: string): string {
  return findNativeAppPath() ? toMaistroDeepLink(httpUrl) : httpUrl;
}
