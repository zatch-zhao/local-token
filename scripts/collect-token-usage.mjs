#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const USAGE_FIELDS = [
  "input_tokens",
  "cached_input_tokens",
  "output_tokens",
  "reasoning_output_tokens",
  "total_tokens",
];

const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
const outFile = path.resolve("public/codex-token-usage.json");

function emptyUsage() {
  return Object.fromEntries(USAGE_FIELDS.map((field) => [field, 0]));
}

function normalizeUsage(value = {}) {
  const usage = emptyUsage();
  for (const field of USAGE_FIELDS) {
    const n = Number(value[field]);
    usage[field] = Number.isFinite(n) && n > 0 ? n : 0;
  }
  return usage;
}

function diffUsage(current, previous) {
  const usage = emptyUsage();
  for (const field of USAGE_FIELDS) {
    usage[field] = Math.max(0, Number(current[field] || 0) - Number(previous[field] || 0));
  }
  return usage;
}

function usageHasValue(usage) {
  return Number(usage?.total_tokens || 0) > 0;
}

function shortId(id = "") {
  return id ? id.slice(0, 8) : "unknown";
}

function displayTitle(value, id = "") {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text) return `Conversation ${shortId(id)}`;
  return text.length > 180 ? `${text.slice(0, 177)}...` : text;
}

function extractSessionId(filePath) {
  const match = path.basename(filePath).match(
    /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i,
  );
  return match?.[1] || "";
}

function projectLabel(cwd = "") {
  if (!cwd) return "Unknown project";
  const normalized = cwd.replace(/\/+$/, "");
  const base = path.basename(normalized) || normalized;
  const parent = path.basename(path.dirname(normalized));
  return parent && parent !== "." ? `${base} (${parent})` : base;
}

function runSqliteJson(dbPath, sql) {
  if (!fs.existsSync(dbPath)) {
    return { ok: false, rows: [], error: "Database not found" };
  }

  const result = spawnSync("sqlite3", ["-json", dbPath, sql], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 100,
  });

  if (result.error || result.status !== 0) {
    return {
      ok: false,
      rows: [],
      error: result.error?.message || result.stderr || "sqlite3 failed",
    };
  }

  try {
    return { ok: true, rows: JSON.parse(result.stdout || "[]"), error: "" };
  } catch (error) {
    return { ok: false, rows: [], error: error.message };
  }
}

async function readJsonlMap(filePath, keyField, valueBuilder) {
  const map = new Map();
  if (!fs.existsSync(filePath)) return map;

  const stream = fs.createReadStream(filePath, { encoding: "utf8" });
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });

  for await (const line of lines) {
    if (!line.trim()) continue;
    try {
      const item = JSON.parse(line);
      const key = item[keyField];
      if (key) map.set(key, valueBuilder(item));
    } catch {
      // Ignore partial lines from active Codex writes.
    }
  }

  return map;
}

async function walkRollouts(root) {
  const files = [];
  if (!fs.existsSync(root)) return files;

  async function visit(dir) {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await visit(fullPath);
      } else if (entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name)) {
        files.push(fullPath);
      }
    }
  }

  await visit(root);
  return files;
}

async function parseRollout(filePath, threadIndex, sessionIndex) {
  const pathSessionId = extractSessionId(filePath);
  let sessionId = pathSessionId;
  const meta = {};
  const rows = [];
  let previousTotal = null;
  let malformedLines = 0;
  let tokenEvents = 0;
  let duplicateEvents = 0;
  let emptyTokenEvents = 0;

  const stream = fs.createReadStream(filePath, { encoding: "utf8" });
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });

  for await (const line of lines) {
    if (!line.trim()) continue;

    let event;
    try {
      event = JSON.parse(line);
    } catch {
      malformedLines += 1;
      continue;
    }

    if (event.type === "session_meta" && event.payload) {
      Object.assign(meta, event.payload);
      sessionId = sessionId || event.payload.id || "";
      continue;
    }

    if (event.type !== "event_msg" || event.payload?.type !== "token_count") {
      continue;
    }

    tokenEvents += 1;
    const info = event.payload.info;
    if (!info?.total_token_usage && !info?.last_token_usage) {
      emptyTokenEvents += 1;
      continue;
    }

    const total = normalizeUsage(info.total_token_usage || info.last_token_usage);
    if (!usageHasValue(total)) {
      emptyTokenEvents += 1;
      continue;
    }

    let usage;
    if (!previousTotal) {
      usage = total;
      previousTotal = total;
    } else if (total.total_tokens > previousTotal.total_tokens) {
      usage = diffUsage(total, previousTotal);
      previousTotal = total;
    } else {
      duplicateEvents += 1;
      continue;
    }

    if (!usageHasValue(usage)) {
      emptyTokenEvents += 1;
      continue;
    }

    rows.push({
      timestamp: event.timestamp || new Date().toISOString(),
      sessionId,
      turnIndex: rows.length + 1,
      tokens: usage,
      totalAfter: total,
      contextWindow: Number(info.model_context_window || 0),
      rateLimit: event.payload.rate_limits || null,
    });
  }

  const thread = threadIndex.get(sessionId) || {};
  const indexed = sessionIndex.get(sessionId) || {};
  const cwd = thread.cwd || meta.cwd || "";
  const title = displayTitle(thread.title || indexed.threadName || meta.thread_name, sessionId);
  const model = thread.model || meta.model || "";
  const reasoningEffort = thread.reasoning_effort || meta.reasoning_effort || "";

  for (const row of rows) {
    row.sessionId = sessionId;
    row.conversationTitle = title;
    row.projectPath = cwd;
    row.projectName = projectLabel(cwd);
    row.model = model;
    row.reasoningEffort = reasoningEffort;
    row.archived = Boolean(thread.archived);
  }

  return {
    sessionId,
    rows,
    stats: {
      tokenEvents,
      duplicateEvents,
      emptyTokenEvents,
      malformedLines,
      filePath,
    },
  };
}

function buildThreads(sqlRows) {
  return sqlRows.map((row) => ({
    id: row.id,
    title: displayTitle(row.title, row.id),
    cwd: row.cwd || "",
    projectName: projectLabel(row.cwd || ""),
    tokensUsed: Number(row.tokens_used || 0),
    archived: Boolean(row.archived),
    rolloutPath: row.rollout_path || "",
    model: row.model || "",
    reasoningEffort: row.reasoning_effort || "",
    createdAt: row.created_at_ms ? new Date(Number(row.created_at_ms)).toISOString() : null,
    updatedAt: row.updated_at_ms ? new Date(Number(row.updated_at_ms)).toISOString() : null,
  }));
}

async function main() {
  await fsp.mkdir(path.dirname(outFile), { recursive: true });

  const stateDb = path.join(codexHome, "state_5.sqlite");
  const threadSql = `
    select id, title, cwd, tokens_used, rollout_path, archived,
           created_at_ms, updated_at_ms, model, reasoning_effort
    from threads
  `;
  const threadResult = runSqliteJson(stateDb, threadSql);
  const threads = buildThreads(threadResult.rows);
  const threadIndex = new Map(threads.map((thread) => [thread.id, thread]));
  const sessionIndex = await readJsonlMap(
    path.join(codexHome, "session_index.jsonl"),
    "id",
    (item) => ({
      threadName: item.thread_name || "",
      updatedAt: item.updated_at || "",
    }),
  );

  const fileSet = new Set();
  for (const thread of threads) {
    if (thread.rolloutPath && fs.existsSync(thread.rolloutPath)) {
      fileSet.add(thread.rolloutPath);
    }
  }

  for (const file of await walkRollouts(path.join(codexHome, "sessions"))) {
    fileSet.add(file);
  }
  for (const file of await walkRollouts(path.join(codexHome, "archived_sessions"))) {
    fileSet.add(file);
  }

  const records = [];
  const parseStats = [];
  const sessionsWithRecords = new Set();

  for (const file of [...fileSet].sort()) {
    const parsed = await parseRollout(file, threadIndex, sessionIndex);
    parseStats.push(parsed.stats);
    if (parsed.rows.length > 0) {
      sessionsWithRecords.add(parsed.sessionId);
      records.push(...parsed.rows);
    }
  }

  for (const thread of threads) {
    if (!sessionsWithRecords.has(thread.id) && thread.tokensUsed > 0) {
      records.push({
        timestamp: thread.updatedAt || thread.createdAt || new Date().toISOString(),
        sessionId: thread.id,
        conversationTitle: thread.title,
        projectPath: thread.cwd,
        projectName: thread.projectName,
        model: thread.model,
        reasoningEffort: thread.reasoningEffort,
        archived: thread.archived,
        turnIndex: 1,
        tokens: {
          ...emptyUsage(),
          total_tokens: thread.tokensUsed,
        },
        totalAfter: {
          ...emptyUsage(),
          total_tokens: thread.tokensUsed,
        },
        contextWindow: 0,
        rateLimit: null,
        estimatedFromThreadTotal: true,
      });
    }
  }

  records.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

  const payload = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    source: {
      codexHome,
      stateDb,
      sqliteAvailable: threadResult.ok,
      sqliteError: threadResult.error,
      filesScanned: fileSet.size,
      tokenEvents: parseStats.reduce((sum, item) => sum + item.tokenEvents, 0),
      duplicateEventsSkipped: parseStats.reduce((sum, item) => sum + item.duplicateEvents, 0),
      emptyTokenEvents: parseStats.reduce((sum, item) => sum + item.emptyTokenEvents, 0),
      malformedLines: parseStats.reduce((sum, item) => sum + item.malformedLines, 0),
    },
    threads,
    records,
  };

  await fsp.writeFile(outFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");

  const totalTokens = records.reduce((sum, record) => sum + Number(record.tokens.total_tokens || 0), 0);
  console.log(`Wrote ${outFile}`);
  console.log(`Records: ${records.length}`);
  console.log(`Rollout files scanned: ${fileSet.size}`);
  console.log(`Total tokens: ${totalTokens.toLocaleString("en-US")}`);
  if (!threadResult.ok) {
    console.warn(`SQLite metadata unavailable: ${threadResult.error}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
