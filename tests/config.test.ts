import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_FEATURES, DEFAULT_VIEWS, loadConfig, saveConfig } from "../src/config.ts";

describe("maistro config & feature flags", () => {
  const originalConfigPath = process.env.MAISTRO_CONFIG_PATH;
  let tempDir: string | null = null;

  afterEach(() => {
    if (originalConfigPath === undefined) {
      delete process.env.MAISTRO_CONFIG_PATH;
    } else {
      process.env.MAISTRO_CONFIG_PATH = originalConfigPath;
    }
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  test("returns defaults when config file does not exist and deep-merges feature/view patches", () => {
    tempDir = mkdtempSync(join(tmpdir(), "maistro-cfg-"));
    process.env.MAISTRO_CONFIG_PATH = join(tempDir, "config.json");

    const initial = loadConfig();
    expect(initial.features).toEqual(DEFAULT_FEATURES);
    expect(initial.views).toEqual(DEFAULT_VIEWS);

    const updated = saveConfig({
      userName: "Avi",
      features: { reviewStage: false, researchDrawer: true },
      views: { hidden: ["starred", "stale"], defaultSort: "priority" },
    });
    expect(updated.userName).toBe("Avi");
    expect(updated.features.reviewStage).toBe(false);
    expect(updated.features.researchDrawer).toBe(true);
    expect(updated.features.sweepDone).toBe(true);
    expect(updated.views.hidden).toEqual(["starred", "stale"]);
    expect(updated.views.defaultSort).toBe("priority");
    expect(updated.views.hideEmptySecondary).toBe(true);

    // Second partial patch preserves earlier feature/view keys
    const updated2 = saveConfig({
      features: { aiReviewDrawer: true },
    });
    expect(updated2.features.reviewStage).toBe(false);
    expect(updated2.features.researchDrawer).toBe(true);
    expect(updated2.features.aiReviewDrawer).toBe(true);
    expect(updated2.views.defaultSort).toBe("priority");
  });

  test("normalizes linearWorkspace slug from URL or bare slug and supports clearing + features.linear toggle", () => {
    tempDir = mkdtempSync(join(tmpdir(), "maistro-cfg-linear-"));
    process.env.MAISTRO_CONFIG_PATH = join(tempDir, "config.json");

    expect(loadConfig().features.linear).toBe(true);
    expect(loadConfig().linearWorkspace).toBeUndefined();

    const fromUrl = saveConfig({
      linearWorkspace: "https://linear.app/acme/team/ENG/active",
      features: { linear: false },
    });
    expect(fromUrl.linearWorkspace).toBe("acme");
    expect(fromUrl.features.linear).toBe(false);

    const fromBare = saveConfig({ linearWorkspace: "  my-org/ " });
    expect(fromBare.linearWorkspace).toBe("my-org");
    expect(fromBare.features.linear).toBe(false);

    const cleared = saveConfig({ linearWorkspace: "" });
    expect(cleared.linearWorkspace).toBeUndefined();
  });
});
