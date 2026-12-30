import { test, expect } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Schema } from "effect"
import { schema as parseSchema } from "@/config/parse"
import { OllamaClient } from "@/local/ollama/client"
import { collectLazyOllamaModelIds, configureOllama, discoverOllama, resolveOllamaSettings } from "@/local/ollama/integration"
import { retryable } from "@/session/retry"
import { SessionV1 } from "@opencode-ai/core/v1/session"

const launcherPath = fileURLToPath(new URL("../../../../scripts/opencode-local.mjs", import.meta.url))

function mockOllamaFetch(options: {
  models: string[]
  loaded?: Array<{ name: string; context_length: number }>
  configuredCtx?: number
  modelMaxCtx?: number
}) {
  return async (url: RequestInfo | URL, init?: RequestInit) => {
    const target = String(url)
    if (target.endsWith("/api/version")) return Response.json({ version: "0.40.26" })
    if (target.endsWith("/api/ps")) return Response.json({ models: options.loaded ?? [] })
    if (target.endsWith("/api/tags")) {
      return Response.json({ models: options.models.map((name) => ({ name, model: name, size: 1024 })) })
    }
    if (target.endsWith("/api/show")) {
      const body = init?.body ? JSON.parse(String(init.body)) : {}
      const params = options.configuredCtx ? `num_ctx ${options.configuredCtx}` : undefined
      return Response.json({
        capabilities: ["completion", "tools"],
        parameters: params,
        details: { family: "qwen4" },
        model_info: { "general.architecture": "qwen4", "qwen4.context_length": options.modelMaxCtx ?? options.configuredCtx ?? 65536 },
        name: body.model,
      })
    }
    return new Response("not found", { status: 404 })
  }
}

test("collectLazyOllamaModelIds supports = syntax, small_model, agent models, and stops at --", () => {
  const ids = collectLazyOllamaModelIds(
    {
      model: "ollama/default-model",
      small_model: "ollama/small",
      agent: {
        coder: { model: "ollama/agent-model" },
        cloud: { model: "anthropic/claude" },
      },
    } as any,
    ["node", "entry", "run", "--model=ollama/eq-model", "-m=ollama/short-eq", "-m", "ollama/spaced", "--", "--model=ollama/ignored"],
  )
  expect(new Set(ids)).toEqual(new Set(["eq-model", "short-eq", "spaced", "default-model", "small", "agent-model"]))
})

test("configureOllama discovers all models by default even with --model=ollama/b in argv", async () => {
  const savedEnv = process.env.OPENCODE_OLLAMA_LAZY_DISCOVERY
  const savedArgv = process.argv
  delete process.env.OPENCODE_OLLAMA_LAZY_DISCOVERY
  process.argv = [...savedArgv.slice(0, 2), "run", "--model=ollama/b", "hello"]
  const cfg: any = { model: "ollama/a" }
  try {
    await configureOllama(cfg, {}, {
      fetch: mockOllamaFetch({ models: ["a", "b", "c"], configuredCtx: 65536 }),
    })
    expect(Object.keys(cfg.provider.ollama.models).sort()).toEqual(["a", "b", "c"])
  } finally {
    process.argv = savedArgv
    if (savedEnv === undefined) delete process.env.OPENCODE_OLLAMA_LAZY_DISCOVERY
    else process.env.OPENCODE_OLLAMA_LAZY_DISCOVERY = savedEnv
  }
})

test("discoverOllama does not shrink configured context to a smaller loaded /api/ps context", async () => {
  const cfg: any = {}
  const settings = resolveOllamaSettings(cfg)
  const defaultSnapshot = await discoverOllama(cfg, settings, {
    includeHardware: false,
    fetch: mockOllamaFetch({
      models: ["qwen4-opencode:64k"],
      loaded: [{ name: "qwen4-opencode:64k", context_length: 24576 }],
      configuredCtx: 65536,
    }),
  })
  expect(defaultSnapshot?.models["qwen4-opencode:64k"].limit.context).toBe(65536)

  const optInSnapshot = await discoverOllama(cfg, settings, {
    includeHardware: false,
    reuseLoadedContext: true,
    fetch: mockOllamaFetch({
      models: ["qwen4-opencode:64k"],
      loaded: [{ name: "qwen4-opencode:64k", context_length: 24576 }],
      configuredCtx: 65536,
    }),
  })
  expect(optInSnapshot?.models["qwen4-opencode:64k"].limit.context).toBe(65536)

  const largerSnapshot = await discoverOllama(cfg, settings, {
    includeHardware: false,
    reuseLoadedContext: true,
    fetch: mockOllamaFetch({
      models: ["qwen4-opencode:64k"],
      loaded: [{ name: "qwen4-opencode:64k", context_length: 98304 }],
      configuredCtx: 65536,
      modelMaxCtx: 131072,
    }),
  })
  expect(largerSnapshot?.models["qwen4-opencode:64k"].limit.context).toBe(98304)
})

test("SessionRetry.retryable fails fast on retryable-flagged 500/502 terminal Ollama errors", () => {
  const oom = new SessionV1.APIError({
    message: "Ollama could not allocate enough memory for this request.",
    statusCode: 500,
    isRetryable: true,
  }).toObject()
  const crash = new SessionV1.APIError({
    message: "The Ollama model runner stopped unexpectedly.",
    statusCode: 500,
    isRetryable: true,
  }).toObject()
  const down = new SessionV1.APIError({
    message: "Ollama connection failed: ECONNREFUSED",
    statusCode: 502,
    isRetryable: true,
  }).toObject()
  const transient = new SessionV1.APIError({
    message: "Temporary upstream overload",
    statusCode: 503,
    isRetryable: true,
  }).toObject()

  expect(retryable(oom, "ollama")).toBeUndefined()
  expect(retryable(crash, "ollama")).toBeUndefined()
  expect(retryable(down, "ollama")).toBeUndefined()
  expect(retryable(transient, "ollama")).toBeDefined()
  expect(retryable(oom, "openai")).toBeDefined()
})

test("OllamaClient.discover strips control characters from omitted-model warnings", async () => {
  const client = new OllamaClient({
    host: "http://127.0.0.1:11434",
    fetch: async () => new Response("boom", { status: 500 }),
  })
  await client.discover(1, [{ name: "bad\u001b[31m\nmodel" }])
  expect(client.warnings.length).toBe(1)
  expect(client.warnings[0]).not.toMatch(/[\x00-\x1f\x7f]/)
  expect(client.warnings[0]).toContain("bad[31mmodel")
})

test("parse.schema skips v2 providers warning when singular provider exists and deduplicates by source", () => {
  const warnings: string[] = []
  const origWarn = console.warn
  console.warn = (msg: unknown) => warnings.push(String(msg))
  const TestSchema = Schema.Struct({})
  try {
    parseSchema(TestSchema, { providers: { ollama: {} }, provider: { ollama: {} } }, "both-source.json")
    expect(warnings.length).toBe(0)

    parseSchema(TestSchema, { providers: { ollama: {} } }, "v2-only-dedup.json")
    parseSchema(TestSchema, { providers: { ollama: {} } }, "v2-only-dedup.json")
    expect(warnings.length).toBe(1)
  } finally {
    console.warn = origWarn
  }
})

test("opencode-local launcher ignores untrusted bun on PATH", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "oc-bun-path-test-"))
  const binDir = path.join(dir, "path-bin")
  const homeDir = path.join(dir, "empty-home")
  try {
    mkdirSync(binDir)
    mkdirSync(homeDir)
    const fakeBun = path.join(binDir, process.platform === "win32" ? "bun.exe" : "bun")
    writeFileSync(fakeBun, "not a real bun binary")
    const nodeBin = Bun.which("node")
    expect(nodeBin).toBeTruthy()
    const result = spawnSync(nodeBin!, [launcherPath, "--version"], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        OPENCODE_BUN: "",
        HOME: homeDir,
        USERPROFILE: homeDir,
        LOCALAPPDATA: homeDir,
        PATH: binDir,
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("Could not find Bun at")
    expect(result.stderr).not.toContain(binDir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
