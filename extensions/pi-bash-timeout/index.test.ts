import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type {
  ExtensionAPI,
  ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";
import register, { resolveShellOptions } from "./index.ts";

type ShellSettings = { shellPath?: string; shellCommandPrefix?: string };
type BashTool = Parameters<ExtensionAPI["registerTool"]>[0];
type SettingsReader = Parameters<typeof resolveShellOptions>[0];

const cwd = process.cwd();
const tempDirs: string[] = [];

after(async () => {
  await Promise.all(
    tempDirs.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

/** Register the extension against a fake pi whose settings the test controls. */
function registerWith(settings: ShellSettings): BashTool {
  let registered: BashTool | undefined;
  const pi = {
    getSettings: () => settings,
    registerTool: (tool: BashTool) => {
      registered = tool;
    },
  } as unknown as ExtensionAPI;
  register(pi);
  assert.ok(registered, "extension did not register the bash tool");
  return registered;
}

/** Minimal session context: the built-in bash tool reads cwd and the PI_* session env from it. */
function makeContext(): ExtensionToolContext {
  return {
    cwd,
    model: undefined,
    thinkingLevel: undefined,
    sessionManager: {
      getSessionId: () => "test-session",
      getSessionFile: () => undefined,
    },
  } as unknown as ExtensionToolContext;
}

async function run(
  tool: BashTool,
  command: string,
  timeout?: number,
): Promise<string> {
  const params = timeout === undefined ? { command } : { command, timeout };
  const result = await tool.execute(
    "test-call",
    params,
    undefined,
    undefined,
    makeContext(),
  );
  return (result.content ?? [])
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");
}

describe("pi-bash-timeout", () => {
  it("keeps the stock description and appends the default-timeout note", () => {
    const tool = registerWith({});
    assert.match(tool.description ?? "", /default timeout: 120s when omitted/);
    assert.equal(tool.name, "bash");
    assert.equal(typeof tool.renderCall, "function");
    assert.equal(typeof tool.renderResult, "function");
  });

  it("applies shellCommandPrefix from settings", async () => {
    const tool = registerWith({
      shellCommandPrefix: "export PI_BASH_TIMEOUT_TEST=prefix-applied",
    });
    const output = await run(tool, 'printf "%s" "$PI_BASH_TIMEOUT_TEST"');
    assert.match(output, /prefix-applied/);
  });

  it("re-reads settings for every call", async () => {
    const settings: ShellSettings = {
      shellCommandPrefix: "export PI_BASH_TIMEOUT_TEST=first",
    };
    const tool = registerWith(settings);

    assert.match(
      await run(tool, 'printf "%s" "$PI_BASH_TIMEOUT_TEST"'),
      /first/,
    );

    settings.shellCommandPrefix = "export PI_BASH_TIMEOUT_TEST=second";
    assert.match(
      await run(tool, 'printf "%s" "$PI_BASH_TIMEOUT_TEST"'),
      /second/,
    );
  });

  it("runs commands through shellPath", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-bash-timeout-"));
    tempDirs.push(dir);
    const shellPath = join(dir, "custom-shell");
    await writeFile(
      shellPath,
      '#!/bin/sh\nprintf "custom-shell-marker\\n"\nexec /bin/bash "$@"\n',
    );
    await chmod(shellPath, 0o755);

    const tool = registerWith({ shellPath });
    const output = await run(tool, 'printf "command-ran\\n"');
    assert.match(output, /custom-shell-marker/);
    assert.match(output, /command-ran/);
  });

  it("still defaults to 120s but lets an explicit timeout win", async () => {
    const tool = registerWith({});
    await assert.rejects(run(tool, "sleep 5", 1), /timed out after 1 seconds/);
  });

  it("expands a leading ~ in shellPath like SettingsManager.getShellPath()", () => {
    const options = resolveShellOptions({
      getSettings: () => ({ shellPath: "~/agent/scripts/pi-scoped-bash" }),
    } as unknown as SettingsReader);
    assert.equal(
      options.shellPath,
      join(homedir(), "agent/scripts/pi-scoped-bash"),
    );
    assert.equal(options.commandPrefix, undefined);
  });

  it("maps shellCommandPrefix to commandPrefix and leaves the default shell alone", () => {
    const options = resolveShellOptions({
      getSettings: () => ({ shellCommandPrefix: "shopt -s expand_aliases" }),
    } as unknown as SettingsReader);
    assert.deepEqual(options, {
      shellPath: undefined,
      commandPrefix: "shopt -s expand_aliases",
    });
  });
});
