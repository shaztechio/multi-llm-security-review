#!/usr/bin/env node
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

// update-models.mjs — resolve the pinned and latest CLI default models for Anthropic (Claude Code),
// Google (Gemini CLI), and OpenAI (Codex) from workflow config and upstream npm/GitHub metadata,
// then update the marked table in README.md.
//
// Usage:
//   node scripts/update-models.mjs           # update README.md in place
//   node scripts/update-models.mjs --check   # exit 1 if README.md is out of date
//   node scripts/update-models.mjs --dry-run # print the generated Markdown block
//   node scripts/update-models.mjs --json    # print the resolved JSON payload

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

export const BEGIN_MARKER = "<!-- BEGIN DEFAULT MODELS -->";
export const END_MARKER = "<!-- END DEFAULT MODELS -->";

const USER_AGENT = "multi-llm-security-review/update-models";
const CLAUDE_MODEL_CONFIG_URL = "https://code.claude.com/docs/en/model-config.md";
const CLAUDE_CHANGELOG_URL = "https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..");
const DEFAULT_WORKFLOW_PATH = resolve(REPO_ROOT, ".github/workflows/security-review.yml");
const DEFAULT_README_PATH = resolve(REPO_ROOT, "README.md");

// ---- semver ----------------------------------------------------------------

export function compareSemver(a, b) {
  const pa = String(a).replace(/^v/, "").split("-")[0].split(".").map((n) => Number(n) || 0);
  const pb = String(b).replace(/^v/, "").split("-")[0].split(".").map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

// ---- workflow parser -------------------------------------------------------

function unquoteYaml(raw) {
  const trimmed = raw.trim().replace(/\s+#.*$/, "").trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function parseWorkflowDefaults(yamlText) {
  const lines = yamlText.replace(/\r\n/g, "\n").split("\n");
  const inputs = {};

  // Parse on.workflow_call.inputs defaults.
  let inInputs = false;
  let inputsIndent = -1;
  let currentInput = null;
  let inputIndent = -1;

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indent = line.search(/\S/);
    const trimmed = line.trim();

    if (!inInputs) {
      if (trimmed === "inputs:") {
        inInputs = true;
        inputsIndent = indent;
      }
      continue;
    }

    if (indent <= inputsIndent) {
      inInputs = false;
      currentInput = null;
      continue;
    }

    if (inputIndent === -1 || indent === inputIndent) {
      const m = trimmed.match(/^([a-z0-9-]+):\s*$/i);
      if (m) {
        currentInput = m[1];
        inputIndent = indent;
        inputs[currentInput] = "";
      }
      continue;
    }

    if (currentInput && indent > inputIndent) {
      const m = trimmed.match(/^default:\s*(.*)$/);
      if (m) inputs[currentInput] = unquoteYaml(m[1]);
    }
  }

  // Parse openai/codex-action reference and optional codex-version in its with: block.
  let codexActionVersion = null;
  let codexCliVersion = inputs["codex-version"] || null;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*(?:-\s+)?uses:\s*openai\/codex-action@([^\s#]+)(?:\s*#\s*(.+))?$/);
    if (!m) continue;
    const ref = m[1];
    const comment = m[2] || "";
    const verMatch = comment.match(/\bv\d+(?:\.\d+)*\b/i);
    codexActionVersion = verMatch ? verMatch[0] : ref.slice(0, 12);

    const stepIndent = lines[i].search(/\S/);
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j];
      if (!next.trim() || next.trim().startsWith("#")) continue;
      const nextIndent = next.search(/\S/);
      if (nextIndent <= stepIndent) break;
      const vm = next.trim().match(/^codex-version:\s*(.+)$/);
      if (vm) {
        const val = unquoteYaml(vm[1]);
        const expr = val.match(/^\$\{\{\s*inputs\.([a-z0-9-]+)\s*\}\}$/i);
        codexCliVersion = expr ? (inputs[expr[1]] || null) : (val || null);
      }
    }
    break;
  }

  return {
    claudeCliVersion: inputs["claude-cli-version"] || null,
    claudeModel: inputs["claude-model"] || "",
    geminiCliVersion: inputs["gemini-cli-version"] || null,
    geminiModel: inputs["gemini-model"] || "",
    codexActionVersion,
    codexCliVersion,
    codexModel: inputs["codex-model"] || "",
  };
}

// ---- pure-JS in-memory .tgz extractor --------------------------------------

export function extractTarEntries(tgzBuffer, predicate) {
  const buf = gunzipSync(tgzBuffer);
  const files = new Map();
  let offset = 0;
  let paxPath = null;
  let gnuLongName = null;

  while (offset + 512 <= buf.length) {
    const header = buf.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;

    const rawName = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const rawPrefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const sizeStr = header.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim();
    const size = sizeStr ? parseInt(sizeStr, 8) : 0;
    const typeflag = String.fromCharCode(header[156] || 48);

    offset += 512;
    const data = buf.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;

    if (typeflag === "x" || typeflag === "g") {
      const text = data.toString("utf8");
      const m = text.match(/\d+ path=([^\n]+)\n/);
      if (m) paxPath = m[1];
      continue;
    }
    if (typeflag === "L") {
      gnuLongName = data.toString("utf8").replace(/\0.*$/, "");
      continue;
    }

    const name = paxPath || gnuLongName || (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
    paxPath = null;
    gnuLongName = null;

    if ((typeflag === "0" || typeflag === "\0") && (!predicate || predicate(name))) {
      files.set(name, Buffer.from(data));
    }
  }
  return files;
}

// ---- provider default-model extractors -------------------------------------

function displayNameToClaudeSlug(displayName) {
  const m = String(displayName || "").match(/\b(Opus|Sonnet|Haiku|Fable)\s+(\d+(?:\.\d+)*)\b/i);
  if (!m) return null;
  return `claude-${m[1].toLowerCase()}-${m[2].replace(/\./g, "-")}`;
}

export function extractClaudeCodeDefaults({ modelConfigMd, changelogMd, targetVersion }) {
  // 1. Identify which tier (e.g., Opus vs Sonnet) is the Anthropic API default from model-config.md.
  let apiDefaultFamily = "opus";
  let docDefaultModel = null;

  const sectionMatch = String(modelConfigMd || "").match(/###\s+`?default`?\s+model setting[\s\S]*?(?=\n##|\n###|$)/i);
  const searchScope = sectionMatch ? sectionMatch[0] : String(modelConfigMd || "");
  for (const line of searchScope.split(/\r?\n/)) {
    if (!line.trim().startsWith("|") || !/Anthropic API/i.test(line)) continue;
    const cells = line.split("|").map((c) => c.trim()).filter(Boolean);
    if (cells.length >= 2) {
      const familyMatch = cells[1].match(/\b(Opus|Sonnet|Haiku|Fable)\b/i);
      if (familyMatch) apiDefaultFamily = familyMatch[1].toLowerCase();
      docDefaultModel = displayNameToClaudeSlug(cells[1]);
      break;
    }
  }

  // 2. Walk CHANGELOG.md releases <= targetVersion to find the active default per model family.
  const sections = String(changelogMd || "")
    .split(/(?=^## )/m)
    .map((body) => {
      const m = body.match(/^##\s+(\d+\.\d+\.\d+)/);
      return m ? { version: m[1], body } : null;
    })
    .filter(Boolean)
    .sort((a, b) => compareSemver(b.version, a.version));

  const families = {};
  const defaultRe = /\(`(claude-(opus|sonnet|haiku|fable)-[0-9a-z.-]+)`\),?\s+now the default\s+(Opus|Sonnet|Haiku|Fable)\s+model/gi;

  for (const { version, body } of sections) {
    if (targetVersion && compareSemver(version, targetVersion) > 0) continue;
    for (const m of body.matchAll(defaultRe)) {
      const slug = m[1];
      const family = m[3].toLowerCase();
      if (!families[family]) families[family] = slug;
    }
  }

  const defaultModel = families[apiDefaultFamily] || docDefaultModel;
  if (!defaultModel) {
    throw new Error(`Could not determine Claude Code default model for version ${targetVersion ?? "latest"}`);
  }

  return {
    apiDefaultFamily,
    defaultModel,
    opus: families.opus || (apiDefaultFamily === "opus" ? docDefaultModel : null),
    sonnet: families.sonnet || (apiDefaultFamily === "sonnet" ? docDefaultModel : null),
    haiku: families.haiku || null,
    fable: families.fable || null,
  };
}

export function extractGeminiCliDefaults(filesMap) {
  let defaultModel = null;
  let previewModel = null;
  let flashModel = null;

  for (const [, buf] of filesMap) {
    const text = Buffer.isBuffer(buf) ? buf.toString("utf8") : String(buf);
    if (!defaultModel) {
      const m = text.match(/(?:var|const|let)\s+DEFAULT_GEMINI_MODEL\s*=\s*["']([^"']+)["']/);
      if (m) defaultModel = m[1];
    }
    if (!previewModel) {
      const m = text.match(/(?:var|const|let)\s+PREVIEW_GEMINI_MODEL\s*=\s*["']([^"']+)["']/);
      if (m) previewModel = m[1];
    }
    if (!flashModel) {
      const m = text.match(/(?:var|const|let)\s+(?:BASE_GEMINI_FLASH_MODEL|DEFAULT_GEMINI_FLASH_MODEL)\s*=\s*["']([^"']+)["']/);
      if (m) flashModel = m[1];
    }
    if (defaultModel && previewModel && flashModel) break;
  }

  if (!defaultModel) {
    throw new Error("Could not find DEFAULT_GEMINI_MODEL in @google/gemini-cli bundle");
  }

  return { defaultModel, previewModel, flashModel };
}

export function extractCodexDefaults(modelsJson) {
  const models = Array.isArray(modelsJson?.models) ? modelsJson.models : [];
  // Mirrors codex-rs/models-manager/src/manager.rs (build_available_models + default_model_from_available)
  // for OPENAI_API_KEY auth (uses_codex_backend = false): sort by priority, filter supported_in_api,
  // and mark the first visibility === "list" entry as default.
  const apiModels = models
    .map((model, index) => ({ model, index }))
    .filter(({ model }) => model && model.slug && model.supported_in_api !== false)
    .sort((a, b) => {
      const pa = typeof a.model.priority === "number" ? a.model.priority : Number.MAX_SAFE_INTEGER;
      const pb = typeof b.model.priority === "number" ? b.model.priority : Number.MAX_SAFE_INTEGER;
      return pa !== pb ? pa - pb : a.index - b.index;
    })
    .map(({ model }) => model);

  const chosen = apiModels.find((m) => m.visibility === "list") || apiModels[0];
  if (!chosen) {
    throw new Error("Could not find an API-supported default model in Codex models.json");
  }

  return {
    defaultModel: chosen.slug,
  };
}

// ---- markdown rendering ----------------------------------------------------

function formatOverride(model) {
  return model ? `\`${model}\`` : "—";
}

export function renderModelsTable(report) {
  const { anthropic, gemini, openai } = report;

  const anthropicCi = `\`${anthropic.pinnedDefaultModel}\` (\`${anthropic.pinnedCliVersion}\`)`;
  const anthropicLatest = `\`${anthropic.latestDefaultModel}\` (\`${anthropic.latestCliVersion}\`)`;

  const geminiCi = `\`${gemini.pinnedDefaultModel}\` (\`${gemini.pinnedCliVersion}\`)`;
  const geminiLatest = `\`${gemini.latestDefaultModel}\` (\`${gemini.latestCliVersion}\`)`;

  const openaiCi = openai.pinnedCliVersion
    ? `\`${openai.pinnedDefaultModel}\` (\`${openai.pinnedCliVersion}\`)`
    : `\`${openai.latestDefaultModel}\` (unpinned → \`${openai.latestCliVersion}\`)`;
  const openaiLatest = `\`${openai.latestDefaultModel}\` (\`${openai.latestCliVersion}\`)`;

  const rows = [
    "| Provider | CLI | Default Model (CI Version) | Default Model (Latest CLI) | Repo Override |",
    "|---|---|---|---|---|",
    `| **Anthropic** | \`@anthropic-ai/claude-code\` | ${anthropicCi} | ${anthropicLatest} | ${formatOverride(anthropic.workflowModel)} |`,
    `| **Google** | \`@google/gemini-cli\` | ${geminiCi} | ${geminiLatest} | ${formatOverride(gemini.workflowModel)} |`,
    `| **OpenAI** | \`@openai/codex\` | ${openaiCi} | ${openaiLatest} | ${formatOverride(openai.workflowModel)} |`,
  ];

  return rows.join("\n");
}

export function replaceMarkedSection(readmeText, generatedMarkdown) {
  const eol = readmeText.includes("\r\n") ? "\r\n" : "\n";
  const normalized = readmeText.replace(/\r\n/g, "\n");
  const start = normalized.indexOf(BEGIN_MARKER);
  const end = normalized.indexOf(END_MARKER);
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`Could not find ${BEGIN_MARKER} ... ${END_MARKER} markers in README.md`);
  }
  const before = normalized.slice(0, start + BEGIN_MARKER.length);
  const after = normalized.slice(end);
  const next = `${before}\n${generatedMarkdown.trim()}\n${after}`;
  return eol === "\r\n" ? next.replace(/\n/g, "\r\n") : next;
}

// ---- network fetchers ------------------------------------------------------

async function fetchOrThrow(url, fetchImpl = fetch) {
  const res = await fetchImpl(url, { headers: { "user-agent": USER_AGENT } });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} fetching ${url}`);
  return res;
}

async function fetchJson(url, fetchImpl = fetch) {
  return (await fetchOrThrow(url, fetchImpl)).json();
}

async function fetchText(url, fetchImpl = fetch) {
  return (await fetchOrThrow(url, fetchImpl)).text();
}

async function fetchBuffer(url, fetchImpl = fetch) {
  return Buffer.from(await (await fetchOrThrow(url, fetchImpl)).arrayBuffer());
}

async function fetchCodexModelsJson(version, fetchImpl = fetch) {
  const refs = version ? [`rust-v${version}`, `v${version}`, "main"] : ["main"];
  const paths = ["codex-rs/models-manager/models.json", "codex-rs/core/models.json"];
  let lastError;
  for (const ref of refs) {
    for (const path of paths) {
      try {
        return await fetchJson(`https://raw.githubusercontent.com/openai/codex/${ref}/${path}`, fetchImpl);
      } catch (err) {
        lastError = err;
      }
    }
  }
  throw new Error(`Failed to fetch Codex models.json for ${version ?? "main"}: ${lastError?.message}`);
}

export async function collectModelsReport({ workflowPath = DEFAULT_WORKFLOW_PATH, fetchImpl = fetch } = {}) {
  const workflow = parseWorkflowDefaults(readFileSync(workflowPath, "utf8"));

  // Fetch npm metadata and Claude docs/changelog in parallel.
  const [
    claudeLatestMeta,
    claudeModelConfigMd,
    claudeChangelogMd,
    geminiPinnedMeta,
    geminiLatestMeta,
    codexLatestMeta,
  ] = await Promise.all([
    fetchJson("https://registry.npmjs.org/@anthropic-ai/claude-code/latest", fetchImpl),
    fetchText(CLAUDE_MODEL_CONFIG_URL, fetchImpl),
    fetchText(CLAUDE_CHANGELOG_URL, fetchImpl),
    fetchJson(`https://registry.npmjs.org/@google/gemini-cli/${workflow.geminiCliVersion}`, fetchImpl),
    fetchJson("https://registry.npmjs.org/@google/gemini-cli/latest", fetchImpl),
    fetchJson("https://registry.npmjs.org/@openai/codex/latest", fetchImpl),
  ]);

  const claudePinnedVersion = workflow.claudeCliVersion || claudeLatestMeta.version;
  const claudeLatestVersion = claudeLatestMeta.version;
  const claudePinnedDefaults = extractClaudeCodeDefaults({
    modelConfigMd: claudeModelConfigMd,
    changelogMd: claudeChangelogMd,
    targetVersion: claudePinnedVersion,
  });
  const claudeLatestDefaults = extractClaudeCodeDefaults({
    modelConfigMd: claudeModelConfigMd,
    changelogMd: claudeChangelogMd,
    targetVersion: claudeLatestVersion,
  });

  // Download Gemini tarballs in memory (deduplicated if pinned === latest).
  const geminiFilter = (name) => name.endsWith(".js") && (name.includes("/bundle/") || name.includes("/dist/"));
  const geminiPinnedTgz = await fetchBuffer(geminiPinnedMeta.dist.tarball, fetchImpl);
  const geminiPinnedDefaults = extractGeminiCliDefaults(extractTarEntries(geminiPinnedTgz, geminiFilter));
  const geminiLatestDefaults = geminiLatestMeta.version === geminiPinnedMeta.version
    ? geminiPinnedDefaults
    : extractGeminiCliDefaults(extractTarEntries(await fetchBuffer(geminiLatestMeta.dist.tarball, fetchImpl), geminiFilter));

  // Fetch Codex models.json for latest (and pinned if codex-version is ever added).
  const codexLatestVersion = codexLatestMeta.version;
  const codexLatestDefaults = extractCodexDefaults(await fetchCodexModelsJson(codexLatestVersion, fetchImpl));
  const codexPinnedDefaults = workflow.codexCliVersion && workflow.codexCliVersion !== codexLatestVersion
    ? extractCodexDefaults(await fetchCodexModelsJson(workflow.codexCliVersion, fetchImpl))
    : codexLatestDefaults;

  return {
    anthropic: {
      pinnedCliVersion: claudePinnedVersion,
      latestCliVersion: claudeLatestVersion,
      workflowModel: workflow.claudeModel,
      pinnedDefaultModel: claudePinnedDefaults.defaultModel,
      latestDefaultModel: claudeLatestDefaults.defaultModel,
    },
    gemini: {
      pinnedCliVersion: geminiPinnedMeta.version,
      latestCliVersion: geminiLatestMeta.version,
      workflowModel: workflow.geminiModel,
      pinnedDefaultModel: geminiPinnedDefaults.defaultModel,
      latestDefaultModel: geminiLatestDefaults.defaultModel,
    },
    openai: {
      codexActionVersion: workflow.codexActionVersion,
      pinnedCliVersion: workflow.codexCliVersion,
      latestCliVersion: codexLatestVersion,
      workflowModel: workflow.codexModel,
      pinnedDefaultModel: codexPinnedDefaults.defaultModel,
      latestDefaultModel: codexLatestDefaults.defaultModel,
    },
  };
}

// ---- CLI entrypoint --------------------------------------------------------

async function main() {
  const args = new Set(process.argv.slice(2));
  const check = args.has("--check");
  const dryRun = args.has("--dry-run");
  const asJson = args.has("--json");

  const report = await collectModelsReport();
  if (asJson) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }

  const markdown = renderModelsTable(report);
  if (dryRun) {
    process.stdout.write(`${markdown}\n`);
    return;
  }

  const current = readFileSync(DEFAULT_README_PATH, "utf8");
  const updated = replaceMarkedSection(current, markdown);

  if (check) {
    if (current !== updated) {
      console.error("README.md default models table is out of date. Run: node scripts/update-models.mjs");
      process.exit(1);
    }
    console.log("README.md default models table is up to date.");
    return;
  }

  if (current === updated) {
    console.log("README.md default models table is already up to date.");
    return;
  }

  writeFileSync(DEFAULT_README_PATH, updated);
  console.log(
    `Updated README.md:\n` +
    `  Anthropic: ${report.anthropic.pinnedCliVersion} (${report.anthropic.pinnedDefaultModel}) | latest ${report.anthropic.latestCliVersion} (${report.anthropic.latestDefaultModel})\n` +
    `  Gemini:    ${report.gemini.pinnedCliVersion} (${report.gemini.pinnedDefaultModel}) | latest ${report.gemini.latestCliVersion} (${report.gemini.latestDefaultModel})${report.gemini.workflowModel ? ` [override: ${report.gemini.workflowModel}]` : ""}\n` +
    `  OpenAI:    codex-action@${report.openai.codexActionVersion} -> @openai/codex@${report.openai.latestCliVersion} (${report.openai.latestDefaultModel})`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err?.message || err);
    process.exit(1);
  });
}
