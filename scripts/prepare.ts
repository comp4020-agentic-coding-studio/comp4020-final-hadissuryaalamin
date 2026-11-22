import { spawnSync } from "node:child_process";

// Best effort, including source archives and installs without writable .git.
// Avoid shell-specific redirection and `true`, so Windows installs work too.
if (spawnSync("git", ["rev-parse", "--git-dir"], { stdio: "ignore" }).status === 0) {
  spawnSync("git", ["config", "core.hooksPath", ".githooks"], { stdio: "ignore" });
}
