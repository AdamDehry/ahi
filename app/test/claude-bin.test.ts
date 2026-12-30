import { after, before, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
  MIN_CLAUDE_CLI_VERSION,
  compareVersions,
  logClaudeBinAtStartup,
  parseClaudeVersion,
  resolveClaudeBin,
  whichOnPath,
} from "../src/claude-bin.js";

let root: string;
let dirA: string;
let dirB: string;

function fakeCli(dir: string, name: string, versionLine: string, mode = 0o755): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\necho "${versionLine}"\n`);
  chmodSync(path, mode);
  return path;
}

before(() => {
  root = mkdtempSync(join(tmpdir(), "claude-bin-test-"));
  dirA = join(root, "a");
  dirB = join(root, "b");
  mkdirSync(dirA);
  mkdirSync(dirB);
});

after(() => rmSync(root, { recursive: true, force: true }));

describe("resolveClaudeBin", () => {
  it("uses AHI_CLAUDE_BIN when set", () => {
    assert.equal(resolveClaudeBin({ AHI_CLAUDE_BIN: "/srv/home/.local/bin/claude" }), "/srv/home/.local/bin/claude");
  });
  it("falls back to bare claude when unset or empty", () => {
    assert.equal(resolveClaudeBin({}), "claude");
    assert.equal(resolveClaudeBin({ AHI_CLAUDE_BIN: "" }), "claude");
  });
});

describe("version parsing and comparison", () => {
  it("parses the CLI's --version output", () => {
    assert.equal(parseClaudeVersion("2.1.285 (Claude Code)"), "2.1.285");
    assert.equal(parseClaudeVersion("2.1.172 (Claude Code)\n"), "2.1.172");
    assert.equal(parseClaudeVersion("claude: command not found"), null);
  });
  it("compares numerically, not lexically", () => {
    assert.ok(compareVersions("2.1.172", MIN_CLAUDE_CLI_VERSION) < 0);
    assert.ok(compareVersions("2.1.285", MIN_CLAUDE_CLI_VERSION) > 0);
    assert.equal(compareVersions(MIN_CLAUDE_CLI_VERSION, "2.1.280"), 0);
    // Lexical order would put "2.1.9" after "2.1.280" and "2.10.0" before "2.9.9".
    assert.ok(compareVersions("2.1.9", "2.1.280") < 0);
    assert.ok(compareVersions("2.10.0", "2.9.9") > 0);
  });
});

describe("whichOnPath", () => {
  it("returns the first executable match in PATH order", () => {
    const a = fakeCli(dirA, "claude", "2.1.172 (Claude Code)");
    fakeCli(dirB, "claude", "2.1.285 (Claude Code)");
    assert.equal(whichOnPath("claude", [dirA, dirB].join(delimiter)), a);
  });
  it("skips non-executable files and directories", () => {
    const d = join(root, "skip");
    mkdirSync(join(d, "claude"), { recursive: true }); // a directory named claude
    const e = join(root, "noexec");
    mkdirSync(e);
    fakeCli(e, "claude", "2.1.999", 0o644);
    const good = fakeCli(dirB, "claude", "2.1.285 (Claude Code)");
    assert.equal(whichOnPath("claude", [d, e, dirB].join(delimiter)), good);
  });
  it("checks an explicit path directly and returns null when nothing resolves", () => {
    const b = fakeCli(dirB, "claude", "2.1.285 (Claude Code)");
    assert.equal(whichOnPath(b, ""), b);
    assert.equal(whichOnPath(join(root, "missing", "claude"), ""), null);
    assert.equal(whichOnPath("claude", join(root, "empty-dir-that-does-not-exist")), null);
  });
});

describe("logClaudeBinAtStartup", () => {
  function capture() {
    const log = mock.method(console, "log", () => {});
    const warn = mock.method(console, "warn", () => {});
    return {
      lines: () => ({
        log: log.mock.calls.map((c) => String(c.arguments[0])),
        warn: warn.mock.calls.map((c) => String(c.arguments[0])),
      }),
      restore: () => { log.mock.restore(); warn.mock.restore(); },
    };
  }

  it("warns when the resolved CLI is older than the minimum", async () => {
    // 2.1.100 matches no real install, so executing anything but this fixture fails the assertion.
    const stale = fakeCli(dirA, "claude", "2.1.100 (Claude Code)");
    const c = capture();
    try {
      await logClaudeBinAtStartup({ PATH: dirA });
      const { log, warn } = c.lines();
      assert.equal(log.length, 1);
      assert.match(log[0], /\[claude-bin\] claude -> .+ \(via PATH \(AHI_CLAUDE_BIN unset\)\): 2\.1\.100/);
      assert.ok(log[0].includes(stale));
      assert.equal(warn.length, 1);
      assert.match(warn[0], /2\.1\.100 < 2\.1\.280/);
    } finally {
      c.restore();
    }
  });

  it("logs without warning when AHI_CLAUDE_BIN points at a current CLI", async () => {
    const current = fakeCli(dirB, "claude", "2.1.285 (Claude Code)");
    const c = capture();
    try {
      await logClaudeBinAtStartup({ AHI_CLAUDE_BIN: current, PATH: dirA });
      const { log, warn } = c.lines();
      assert.deepEqual(warn, []);
      assert.equal(log.length, 1);
      assert.match(log[0], /via AHI_CLAUDE_BIN\): 2\.1\.285/);
    } finally {
      c.restore();
    }
  });

  it("warns, and does not throw, when the binary cannot be found", async () => {
    const c = capture();
    try {
      await logClaudeBinAtStartup({ AHI_CLAUDE_BIN: join(root, "nope", "claude"), PATH: "" });
      const { log, warn } = c.lines();
      assert.deepEqual(log, []);
      assert.equal(warn.length, 1);
      assert.match(warn[0], /not found/);
    } finally {
      c.restore();
    }
  });
});
