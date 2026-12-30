/**
 * Opt-in browser error reporting to Sentry's Envelope API.
 * Strictly inert until enabled via `setBrowserTelemetryEnabled(true)`.
 */

const SENTRY_DSN =
  "https://ef2c095dc7b5d473ca3749c7b41e593c@o4505545362243584.ingest.us.sentry.io/4512692700184576";
const SENTRY_ENVELOPE_URL =
  "https://o4505545362243584.ingest.us.sentry.io/api/4512692700184576/envelope/";

let enabled = false;
let appVersion = "unknown";
let listenersInstalled = false;

function scrub(text: string): string {
  return text
    .replace(/\/Users\/[^/\s:)]+/g, "/Users/<redacted>")
    .replace(/\/home\/[^/\s:)]+/g, "/home/<redacted>");
}

function makeEventId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().replace(/-/g, "");
  }
  return Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
}

export function captureBrowserError(error: unknown, extraTags?: Record<string, string>): void {
  if (!enabled) return;
  const errObj =
    error instanceof Error
      ? error
      : new Error(typeof error === "string" ? error : String(error));
  const eventId = makeEventId();
  const header = JSON.stringify({
    event_id: eventId,
    sent_at: new Date().toISOString(),
    dsn: SENTRY_DSN,
  });
  const itemHeader = JSON.stringify({ type: "event" });
  const payload = JSON.stringify({
    event_id: eventId,
    timestamp: Date.now() / 1000,
    platform: "javascript",
    level: "error",
    release: `maistro@${appVersion}`,
    environment: "production",
    tags: {
      component: "ui",
      native:
        typeof document !== "undefined" && document.documentElement.dataset.maistroNative === "1"
          ? "true"
          : "false",
      ...(extraTags ?? {}),
    },
    exception: {
      values: [
        {
          type: errObj.name || "Error",
          value: scrub(errObj.message || "Unknown UI error"),
        },
      ],
    },
  });

  try {
    void fetch(SENTRY_ENVELOPE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope" },
      body: `${header}\n${itemHeader}\n${payload}\n`,
      keepalive: true,
    }).catch(() => {});
  } catch {}
}

export function configureBrowserTelemetry(nextEnabled: boolean, version?: string): void {
  enabled = nextEnabled;
  if (version) appVersion = version;
  if (!listenersInstalled && typeof window !== "undefined") {
    listenersInstalled = true;
    window.addEventListener("error", (event) => {
      if (!enabled) return;
      captureBrowserError(event.error ?? event.message, { mechanism: "window.error" });
    });
    window.addEventListener("unhandledrejection", (event) => {
      if (!enabled) return;
      captureBrowserError(event.reason, { mechanism: "unhandledrejection" });
    });
  }
}
