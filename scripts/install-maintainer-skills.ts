import { homedir } from "node:os";
import { join } from "node:path";
import { installSharedSkill } from "../src/shared-skills.ts";

for (const name of ["maistro-changelog", "maistro-release"]) {
  try {
    console.log(installSharedSkill(homedir(), join(import.meta.dir, "..", "maintainer-skills", name)));
  } catch (error) {
    console.error(String(error));
    process.exitCode = 1;
  }
}
