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
  for (const candidate of NATIVE_APP_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Wraps a local mAIstro HTTP URL into a maistro:// deep link so LaunchServices
 * focuses the running mAIstro.app window and navigates in-place.
 */
export function toMaistroDeepLink(httpUrl: string): string {
  return `maistro://open?url=${encodeURIComponent(httpUrl)}`;
}

/**
 * Builds the /usr/bin/open command args to open a mAIstro UI URL,
 * preferring the native mAIstro.app shell when installed.
 */
export function buildOpenUiArgs(httpUrl: string): string[] {
  const appPath = findNativeAppPath();
  if (appPath) {
    return ["-a", appPath, toMaistroDeepLink(httpUrl)];
  }
  return [httpUrl];
}

/**
 * Returns the URL to pass to terminal-notifier `-open`, preferring maistro://
 * when the native app is installed so clicking a notification focuses mAIstro.app.
 */
export function resolveNotificationOpenUrl(httpUrl: string): string {
  return findNativeAppPath() ? toMaistroDeepLink(httpUrl) : httpUrl;
}
