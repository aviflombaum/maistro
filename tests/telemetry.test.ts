import { describe, expect, test } from "bun:test";
import {
  buildSentryEnvelope,
  buildUmamiPayload,
  captureSentryError,
  isTelemetryDisabledByEnv,
  isTelemetryEnabled,
  parseSentryDsn,
  scrubPaths,
  sendUmamiEvent,
  SENTRY_DSN,
  UMAMI_ENDPOINT,
  UMAMI_HOSTNAME,
  UMAMI_WEBSITE_ID,
} from "../src/telemetry.ts";

describe("opt-in Umami + Sentry telemetry", () => {
  test("telemetry is off by default and respects MAISTRO_NO_TELEMETRY / DO_NOT_TRACK overrides", () => {
    expect(isTelemetryEnabled(false, {})).toBe(false);
    expect(isTelemetryEnabled(true, {})).toBe(true);
    expect(isTelemetryDisabledByEnv({ MAISTRO_NO_TELEMETRY: "1" })).toBe(true);
    expect(isTelemetryDisabledByEnv({ DO_NOT_TRACK: "1" })).toBe(true);
    expect(isTelemetryEnabled(true, { MAISTRO_NO_TELEMETRY: "1" })).toBe(false);
    expect(isTelemetryEnabled(true, { DO_NOT_TRACK: "1" })).toBe(false);
  });

  test("scrubPaths strips home directories and macOS/Linux usernames", () => {
    const scrubbed = scrubPaths("ENOENT at /Users/alice/secret-repo/file.ts and /home/bob/work/app.ts");
    expect(scrubbed).not.toContain("alice");
    expect(scrubbed).not.toContain("bob");
    expect(scrubbed).toContain("/Users/<redacted>/secret-repo/file.ts");
    expect(scrubbed).toContain("/home/<redacted>/work/app.ts");
  });

  test("buildUmamiPayload produces valid Umami /api/send event payload", () => {
    const payload = buildUmamiPayload({
      eventName: "app_started",
      url: "/daemon",
      data: { version: "1.7.1", os: "darwin", arch: "arm64", terminals: "rex" },
    }) as { type: string; payload: Record<string, unknown> };
    expect(payload.type).toBe("event");
    expect(payload.payload.website).toBe(UMAMI_WEBSITE_ID);
    expect(payload.payload.hostname).toBe(UMAMI_HOSTNAME);
    expect(payload.payload.name).toBe("app_started");
    expect(payload.payload.data).toEqual({
      version: "1.7.1",
      os: "darwin",
      arch: "arm64",
      terminals: "rex",
    });

    const pageview = buildUmamiPayload({ url: "/daemon", title: "mAIstro · daemon" }) as {
      type: string;
      payload: Record<string, unknown>;
    };
    expect(pageview.type).toBe("event");
    expect(pageview.payload.name).toBeUndefined();
    expect(pageview.payload.url).toBe("/daemon");
    expect(pageview.payload.title).toBe("mAIstro · daemon");
  });

  test("parseSentryDsn and buildSentryEnvelope format a valid scrubbed Sentry envelope", () => {
    const parsed = parseSentryDsn(SENTRY_DSN);
    expect(parsed?.projectId).toBe("4512692700184576");
    expect(parsed?.envelopeUrl).toBe(
      "https://o4505545362243584.ingest.us.sentry.io/api/4512692700184576/envelope/",
    );

    const err = new Error("Boom at /Users/secretuser/code/app.ts");
    const env = buildSentryEnvelope({ error: err, version: "1.7.1", component: "daemon" });
    expect(env).not.toBeNull();
    const lines = env!.body.trim().split("\n");
    expect(lines.length).toBe(3);
    const event = JSON.parse(lines[2]!) as {
      release: string;
      exception: { values: Array<{ value: string }> };
    };
    expect(event.release).toBe("maistro@1.7.1");
    expect(event.exception.values[0]?.value).not.toContain("secretuser");
  });

  test("sendUmamiEvent and captureSentryError are no-ops when disabled", async () => {
    let called = 0;
    const mockFetch = (async () => {
      called++;
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;

    expect(
      await sendUmamiEvent({ enabled: false, eventName: "app_started", fetchImpl: mockFetch }),
    ).toBe(false);
    expect(
      await captureSentryError({
        enabled: false,
        error: new Error("test"),
        version: "1.7.1",
        fetchImpl: mockFetch,
      }),
    ).toBeNull();
    expect(called).toBe(0);

    // When enabled, calls the expected endpoints
    let lastUrl = "";
    const recordingFetch = (async (url: string | URL | Request) => {
      lastUrl = String(url);
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;

    expect(
      await sendUmamiEvent({
        enabled: true,
        eventName: "app_started",
        fetchImpl: recordingFetch,
      }),
    ).toBe(true);
    expect(lastUrl).toBe(UMAMI_ENDPOINT);

    const eventId = await captureSentryError({
      enabled: true,
      error: new Error("test error"),
      version: "1.7.1",
      fetchImpl: recordingFetch,
    });
    expect(eventId).toMatch(/^[0-9a-f]{32}$/);
    expect(lastUrl).toContain("/api/4512692700184576/envelope/");
  });
});
