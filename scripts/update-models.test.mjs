// Copyright 2026 Shazron Abdullah
// SPDX-License-Identifier: Apache-2.0
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

// Run with: node --test scripts/update-models.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import {
  BEGIN_MARKER,
  END_MARKER,
  compareSemver,
  extractClaudeCodeDefaults,
  extractCodexDefaults,
  extractGeminiCliDefaults,
  extractTarEntries,
  parseWorkflowDefaults,
  renderModelsTable,
  replaceMarkedSection,
} from "./update-models.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function makeTarRecord(name, content, { typeflag = "0", prefix = "" } = {}) {
  const data = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, Math.min(name.length, 100), "utf8");
  header.write("0000644\0", 100, 8, "utf8");
  header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124, 12, "utf8");
  header.write("00000000000\0", 136, 12, "utf8");
  header.write(typeflag, 156, 1, "utf8");
  header.write("ustar\0", 257, 6, "utf8");
  if (prefix) header.write(prefix, 345, Math.min(prefix.length, 155), "utf8");
  const pad = (512 - (data.length % 512)) % 512;
  return Buffer.concat([header, data, Buffer.alloc(pad, 0)]);
}

function makePaxHeader(fullPath) {
  const body = `path=${fullPath}\n`;
  let len = body.length + 2;
  while (`${len} ${body}`.length !== len) len = `${len} ${body}`.length;
  return makeTarRecord("PaxHeader", `${len} ${body}`, { typeflag: "x" });
}

test("compareSemver compares numeric release versions", () => {
  assert.ok(compareSemver("2.1.260", "2.1.358") < 0);
  assert.ok(compareSemver("2.1.358", "2.1.260") > 0);
  assert.equal(compareSemver("v0.66.0", "0.66.0"), 0);
  assert.ok(compareSemver("2.1.280", "2.1.260") > 0);
});

test("parseWorkflowDefaults extracts current workflow pins and defaults", () => {
  const workflow = readFileSync(resolve(REPO_ROOT, ".github/workflows/security-review.yml"), "utf8");
  const parsed = parseWorkflowDefaults(workflow);
  assert.equal(parsed.claudeCliVersion, "2.1.358");
  assert.equal(parsed.claudeModel, "claude-opus-5-6");
  assert.equal(parsed.geminiCliVersion, "0.74.1");
  assert.equal(parsed.geminiModel, "gemini-4-carbon");
  assert.equal(parsed.codexActionVersion, "v1.11");
  assert.equal(parsed.codexCliVersion, null);
  assert.equal(parsed.codexModel, "gpt-6.3-astra");
});

test("parseWorkflowDefaults resolves optional codex-version input and literal pins", () => {
  const yaml = `
on:
  workflow_call:
    inputs:
      claude-cli-version:
        default: "2.1.358"
      claude-model:
        default: "claude-sonnet-5-6"
      gemini-cli-version:
        default: "0.74.1"
      gemini-model:
        default: ""
      codex-version:
        default: "0.180.0"
      codex-model:
        default: "gpt-6.2-sol"
jobs:
  review:
    steps:
      - uses: openai/codex-action@deadbeef # v1.12
        with:
          codex-version: \${{ inputs.codex-version }}
`;
  const parsed = parseWorkflowDefaults(yaml);
  assert.equal(parsed.claudeCliVersion, "2.1.358");
  assert.equal(parsed.claudeModel, "claude-sonnet-5-6");
  assert.equal(parsed.geminiModel, "");
  assert.equal(parsed.codexActionVersion, "v1.12");
  assert.equal(parsed.codexCliVersion, "0.180.0");
  assert.equal(parsed.codexModel, "gpt-6.2-sol");
});

test("extractTarEntries handles USTAR, PAX extended headers, and GNU long names", () => {
  const longName = "package/bundle/very-long-chunk-name-from-gnu-header.js";
  const paxName = "package/bundle/pax-extended-chunk.js";
  const tgz = gzipSync(Buffer.concat([
    makeTarRecord("chunk-a.js", 'var DEFAULT_GEMINI_MODEL = "gemini-2.5-pro";', { prefix: "package/bundle" }),
    makePaxHeader(paxName),
    makeTarRecord("short.js", "pax-body"),
    makeTarRecord("././@LongLink", `${longName}\0`, { typeflag: "L" }),
    makeTarRecord("truncated.js", "gnu-body"),
    Buffer.alloc(1024, 0),
  ]));

  const entries = extractTarEntries(tgz, (name) => name.endsWith(".js"));
  assert.equal(entries.get("package/bundle/chunk-a.js")?.toString("utf8"), 'var DEFAULT_GEMINI_MODEL = "gemini-2.5-pro";');
  assert.equal(entries.get(paxName)?.toString("utf8"), "pax-body");
  assert.equal(entries.get(longName)?.toString("utf8"), "gnu-body");
});

test("extractClaudeCodeDefaults resolves pinned and latest CLI defaults from docs + changelog", () => {
  const modelConfigMd = `
### \`default\` model setting

| Account type | Default model |
| :- | :- |
| Pro, Max, Ultra, Team, and Anthropic API | Opus 5.6 |
| Microsoft Foundry | Sonnet 5.6 |
`;
  const changelogMd = `
## 2.1.354
- Added Claude Opus 5.6 (\`claude-opus-5-6\`), now the default Opus model on most plans and providers
- Added Claude Sonnet 5.6 (\`claude-sonnet-5-6\`), now the default Sonnet model on most plans and providers

## 2.1.293
- Added Claude Haiku 5.5 (\`claude-haiku-5-5\`), now the default Haiku model on the Anthropic API

## 2.1.280
- Added Claude Opus 5.5 (\`claude-opus-5-5\`), now the default Opus model

## 2.1.219
- Added Claude Opus 5 (\`claude-opus-5\`), now the default Opus model
`;

  const pinned = extractClaudeCodeDefaults({ modelConfigMd, changelogMd, targetVersion: "2.1.260" });
  assert.equal(pinned.apiDefaultFamily, "opus");
  assert.equal(pinned.defaultModel, "claude-opus-5");

  const latest = extractClaudeCodeDefaults({ modelConfigMd, changelogMd, targetVersion: "2.1.358" });
  assert.equal(latest.defaultModel, "claude-opus-5-6");
  assert.equal(latest.sonnet, "claude-sonnet-5-6");
  assert.equal(latest.haiku, "claude-haiku-5-5");

  const fallback = extractClaudeCodeDefaults({ modelConfigMd, changelogMd: "", targetVersion: "2.1.358" });
  assert.equal(fallback.defaultModel, "claude-opus-5-6");
});

test("extractGeminiCliDefaults reads DEFAULT_GEMINI_MODEL from bundle chunks", () => {
  const files = new Map([
    ["package/bundle/chunk-1.js", Buffer.from("console.log('noop');")],
    ["package/bundle/chunk-2.js", Buffer.from(
      'var BASE_GEMINI_FLASH_MODEL = "gemini-2.5-flash";\n' +
      'var DEFAULT_GEMINI_MODEL = "gemini-2.5-pro";\n' +
      'var PREVIEW_GEMINI_MODEL = "gemini-3-pro-preview";\n',
    )],
  ]);
  assert.deepEqual(extractGeminiCliDefaults(files), {
    defaultModel: "gemini-2.5-pro",
    previewModel: "gemini-3-pro-preview",
    flashModel: "gemini-2.5-flash",
  });
});

test("extractCodexDefaults picks highest-priority API-supported list model", () => {
  const catalog = {
    models: [
      { slug: "chatgpt-only", priority: 0, supported_in_api: false, visibility: "list" },
      { slug: "gpt-6.2-sol", priority: 2, supported_in_api: true, visibility: "list" },
      { slug: "hidden-top", priority: 0, supported_in_api: true, visibility: "hide" },
      { slug: "gpt-6.3-astra", priority: 1, supported_in_api: true, visibility: "list" },
    ],
  };
  assert.deepEqual(extractCodexDefaults(catalog), { defaultModel: "gpt-6.3-astra" });
});

test("renderModelsTable outputs CLI defaults for Anthropic, Google, and OpenAI only", () => {
  const table = renderModelsTable({
    anthropic: {
      pinnedCliVersion: "2.1.260",
      latestCliVersion: "2.1.358",
      workflowModel: "",
      pinnedDefaultModel: "claude-opus-5",
      latestDefaultModel: "claude-opus-5-6",
    },
    gemini: {
      pinnedCliVersion: "0.66.0",
      latestCliVersion: "0.74.1",
      workflowModel: "gemini-4-neon",
      pinnedDefaultModel: "gemini-2.5-pro",
      latestDefaultModel: "gemini-2.5-pro",
    },
    openai: {
      codexActionVersion: "v1.11",
      pinnedCliVersion: null,
      latestCliVersion: "0.180.0",
      workflowModel: "",
      pinnedDefaultModel: "gpt-6.3-astra",
      latestDefaultModel: "gpt-6.3-astra",
    },
  });

  assert.match(table, /\| Provider \| CLI \| Default Model \(CI Version\) \| Default Model \(Latest CLI\) \| Repo Override \|/);
  assert.match(table, /\| \*\*Anthropic\*\* \| `@anthropic-ai\/claude-code` \| `claude-opus-5` \(`2\.1\.260`\) \| `claude-opus-5-6` \(`2\.1\.358`\) \| — \|/);
  assert.match(table, /\| \*\*Google\*\* \| `@google\/gemini-cli` \| `gemini-2\.5-pro` \(`0\.66\.0`\) \| `gemini-2\.5-pro` \(`0\.74\.1`\) \| `gemini-4-neon` \|/);
  assert.match(table, /\| \*\*OpenAI\*\* \| `@openai\/codex` \| `gpt-6\.3-astra` \(unpinned → `0\.180\.0`\) \| `gpt-6\.3-astra` \(`0\.180\.0`\) \| — \|/);
  assert.doesNotMatch(table, /openrouter|\$/i);
});

test("replaceMarkedSection preserves CRLF and LF line endings idempotently", () => {
  const crlf = `Header\r\n${BEGIN_MARKER}\r\nold\r\n${END_MARKER}\r\nFooter\r\n`;
  const once = replaceMarkedSection(crlf, "| A | B |\n|---|---|\n| 1 | 2 |");
  assert.equal(once, `Header\r\n${BEGIN_MARKER}\r\n| A | B |\r\n|---|---|\r\n| 1 | 2 |\r\n${END_MARKER}\r\nFooter\r\n`);
  assert.equal(replaceMarkedSection(once, "| A | B |\n|---|---|\n| 1 | 2 |"), once);

  const lf = `Header\n${BEGIN_MARKER}\nold\n${END_MARKER}\nFooter\n`;
  const onceLf = replaceMarkedSection(lf, "new");
  assert.equal(onceLf, `Header\n${BEGIN_MARKER}\nnew\n${END_MARKER}\nFooter\n`);

  assert.throws(() => replaceMarkedSection("no markers here", "new"));
});
