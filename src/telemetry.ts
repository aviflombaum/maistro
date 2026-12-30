/**
 * Opt-in, privacy-first anonymous telemetry (self-hosted Umami) and
 * path-scrubbed crash reporting (Sentry Envelope API).
 *
 * Disabled by default. Only active when `config.telemetry === true` AND
 * neither `MAISTRO_NO_TELEMETRY` nor `DO_NOT_TRACK` is set.
 * Never transmits ticket content, prompts, repo names, or user file paths.
 */

import { homedir } from "node:os";

export const UMAMI_ENDPOINT = "https://u.wip.dev/api/send";
export const UMAMI_WEBSITE_ID = "07e8c633-e6a9-4da6-be20-800e757b3dc2";
export const UMAMI_HOSTNAME = "app.maistro.avi.nyc";

export const SENTRY_DSN =
  "https://ef2c095dc7b5d473ca3749c7b41e593c@o4505545362243584.ingest.us.sentry.io/4512692700184576";

export function isTelemetryDisabledByEnv(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const noTel = (env.MAISTRO_NO_TELEMETRY ?? "").trim().toLowerCase();
  if (noTel === "1" || noTel === "true" || noTel === "yes") return true;
  const dnt = (env.DO_NOT_TRACK ?? "").trim().toLowerCase();
  if (dnt === "1" || dnt === "true") return true;
  return false;
}

export function isTelemetryEnabled(
  configTelemetry: boolean,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!configTelemetry) return false;
  if (isTelemetryDisabledByEnv(env)) return false;
  return true;
}

/**
 * Scrub local home directory paths and macOS/Linux usernames from error messages
 * and stack traces before transmitting to Sentry.
 */
export function scrubPaths(input: string): string {
  let out = input;
  const home = homedir();
  if (home && home.length > 1) {
    out = out.split(home).join("~");
  }
  out = out.replace(/\/Users\/[^/\s:)]+/g, "/Users/<redacted>");
  out = out.replace(/\/home\/[^/\s:)]+/g, "/home/<redacted>");
  return out;
}

export interface ParsedSentryDsn {
  publicKey: string;
  host: string;
  projectId: string;
  envelopeUrl: string;
}

export function parseSentryDsn(dsn: string): ParsedSentryDsn | null {
  try {
    const u = new URL(dsn);
    const publicKey = u.username;
    const projectId = u.pathname.replace(/^\/+/, "").split("/")[0];
    if (!publicKey || !projectId || !u.host) return null;
    return {
      publicKey,
      host: u.host,
      projectId,
      envelopeUrl: `${u.protocol}//${u.host}/api/${projectId}/envelope/`,
    };
  } catch {
    return null;
  }
}

export function buildUmamiPayload(opts: {
  eventName?: string;
  url?: string;
  title?: string;
  data?: Record<string, string | number | boolean>;
}): Record<string, unknown> {
  return {
    type: "event",
    payload: {
      website: UMAMI_WEBSITE_ID,
      hostname: UMAMI_HOSTNAME,
      language: "en-US",
      url: opts.url ?? "/daemon",
      ...(opts.title ? { title: opts.title } : {}),
      ...(opts.eventName ? { name: opts.eventName } : {}),
      ...(opts.data ? { data: opts.data } : {}),
    },
  };
}

function parseStackFrames(stack?: string): Array<{
  filename: string;
  function: string;
  lineno?: number;
  colno?: number;
}> {
  if (!stack) return [];
  const frames: Array<{
    filename: string;
    function: string;
    lineno?: number;
    colno?: number;
  }> = [];
  for (const rawLine of stack.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("at ")) continue;
    const match = line.match(/^at\s+(?:(.+?)\s+\()?([^()\s]+?):(\d+):(\d+)\)?$/);
    if (match) {
      frames.push({
        function: scrubPaths(match[1] || "<anonymous>"),
        filename: scrubPaths(match[2] || "<unknown>"),
        lineno: Number(match[3]),
        colno: Number(match[4]),
      });
    }
  }
  // Sentry expects frames oldest-first
  return frames.reverse();
}

export function buildSentryEnvelope(opts: {
  error: unknown;
  version: string;
  component?: "daemon" | "cli" | "ui";
  tags?: Record<string, string>;
  dsn?: string;
}): { envelopeUrl: string; body: string; eventId: string } | null {
  const dsn = opts.dsn ?? SENTRY_DSN;
  const parsed = parseSentryDsn(dsn);
  if (!parsed) return null;

  const errObj =
    opts.error instanceof Error
      ? opts.error
      : new Error(typeof opts.error === "string" ? opts.error : String(opts.error));

  const eventId = crypto.randomUUID().replace(/-/g, "");
  const sentAt = new Date().toISOString();
  const frames = parseStackFrames(errObj.stack);

  const header = JSON.stringify({
    event_id: eventId,
    sent_at: sentAt,
    dsn,
  });
  const itemHeader = JSON.stringify({ type: "event" });
  const eventPayload = JSON.stringify({
    event_id: eventId,
    timestamp: Date.now() / 1000,
    platform: "javascript",
    level: "error",
    release: `maistro@${opts.version}`,
    environment: process.env.MAISTRO_ENV || "production",
    tags: {
      component: opts.component ?? "daemon",
      os: process.platform,
      arch: process.arch,
      ...(opts.tags ?? {}),
    },
    exception: {
      values: [
        {
          type: errObj.name || "Error",
          value: scrubPaths(errObj.message || "Unknown error"),
          ...(frames.length > 0 ? { stacktrace: { frames } } : {}),
        },
      ],
    },
  });

  return {
    envelopeUrl: parsed.envelopeUrl,
    body: `${header}\n${itemHeader}\n${eventPayload}\n`,
    eventId,
  };
}

export async function sendUmamiEvent(opts: {
  enabled: boolean;
  eventName?: string;
  url?: string;
  title?: string;
  data?: Record<string, string | number | boolean>;
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  if (!isTelemetryEnabled(opts.enabled)) return false;
  const fn = opts.fetchImpl ?? fetch;
  try {
    const res = await fn(UMAMI_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) mAIstro/${opts.data?.version ?? "app"}`,
      },
      body: JSON.stringify(buildUmamiPayload(opts)),
      signal: AbortSignal.timeout(3_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function captureSentryError(opts: {
  enabled: boolean;
  error: unknown;
  version: string;
  component?: "daemon" | "cli" | "ui";
  tags?: Record<string, string>;
  dsn?: string;
  fetchImpl?: typeof fetch;
}): Promise<string | null> {
  if (!isTelemetryEnabled(opts.enabled)) return null;
  const envelope = buildSentryEnvelope(opts);
  if (!envelope) return null;
  const fn = opts.fetchImpl ?? fetch;
  try {
    const res = await fn(envelope.envelopeUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope" },
      body: envelope.body,
      signal: AbortSignal.timeout(3_000),
    });
    return res.ok ? envelope.eventId : null;
  } catch {
    return null;
  }
}
