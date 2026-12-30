#!/usr/bin/env node
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { homedir } from "node:os"
import path from "node:path"

// A Bun parent may already have loaded the project's .env before this file runs.
if (process.versions.bun) {
  console.error("Start OpenCode Local with Node, not Bun: node /path/to/scripts/opencode-local.mjs")
  process.exit(1)
}

const cwd = process.cwd()
const bunName = process.platform === "win32" ? "bun.exe" : "bun"

function isWithinOrAncestor(candidateDir, targetDir) {
  const norm = (p) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p))
  const c = norm(candidateDir)
  const t = norm(targetDir)
  if (c === t) return true
  const relCT = path.relative(c, t)
  const relTC = path.relative(t, c)
  return (!relCT.startsWith("..") && !path.isAbsolute(relCT)) || (!relTC.startsWith("..") && !path.isAbsolute(relTC))
}

function resolveBunExecutable() {
  if (process.env.OPENCODE_BUN) {
    if (!path.isAbsolute(process.env.OPENCODE_BUN)) {
      console.error("OPENCODE_BUN must be an absolute path to a trusted Bun executable.")
      process.exit(1)
    }
    return process.env.OPENCODE_BUN
  }
  const candidates = [
    path.join(homedir(), ".bun", "bin", bunName),
    ...(process.platform === "win32" && process.env.LOCALAPPDATA
      ? [path.join(process.env.LOCALAPPDATA, "bun", "bin", bunName)]
      : []),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  const pathDirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)
  for (const dir of pathDirs) {
    if (!path.isAbsolute(dir) || isWithinOrAncestor(dir, cwd)) continue
    const candidate = path.join(dir, bunName)
    if (existsSync(candidate)) return candidate
  }
  return candidates[0]
}

const executable = resolveBunExecutable()
if (!existsSync(executable)) {
  console.error(`Could not find Bun at "${executable}". Install Bun 1.3.14 or set OPENCODE_BUN to its trusted absolute path.`)
  process.exit(1)
}

// Launcher-only switches, consumed here and never passed to the agent.
// Recognized anywhere before `--` so `run --low ...` works too.
const rawArgs = process.argv.slice(2)
const args = []
let lowFlag = false
let leanFlag = false
let pastDashDash = false
for (const arg of rawArgs) {
  if (arg === "--") {
    pastDashDash = true
    args.push(arg)
    continue
  }
  if (!pastDashDash && arg === "--low") {
    lowFlag = true
    continue
  }
  if (!pastDashDash && (arg === "--lean" || arg === "--ultra-low")) {
    leanFlag = true
    continue
  }
  args.push(arg)
}
const envFlag = (name) => ["1", "true", "yes", "on"].includes((process.env[name] ?? "").trim().toLowerCase())
const lean = leanFlag || envFlag("OPENCODE_LOCAL_LEAN")
const low = lowFlag || lean || envFlag("OPENCODE_LOCAL_LOW")

const entry = fileURLToPath(new URL("../packages/opencode/src/index.ts", import.meta.url))
// Resolve the conditional Bun export inside Bun, not through Node's resolver.
const preload = fileURLToPath(new URL("../packages/opencode/script/local-preload.ts", import.meta.url))
const config = fileURLToPath(new URL("./local-runtime.bunfig.toml", import.meta.url))
const environment = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !["PWD", "BUN_OPTIONS"].includes(key.toUpperCase())),
)
// Upstream `run` uses PWD for its local server. A subprocess cwd does not update
// inherited PWD; carrying the parent's value can select the wrong project.
environment.PWD = cwd
if (low) environment.OPENCODE_DISABLE_EXTERNAL_SKILLS = "1"
if (lean) {
  environment.OPENCODE_LOCAL_LEAN = "1"
  environment.OPENCODE_DISABLE_CLAUDE_CODE_PROMPT = "1"
}

const child = spawn(executable, [
  "run",
  "--no-env-file",
  `--cwd=${cwd}`,
  `--config=${config}`,
  "--conditions=browser",
  `--preload=${preload}`,
  entry,
  ...args,
], {
  cwd,
  stdio: "inherit",
  shell: false,
  windowsHide: true,
  env: environment,
})
child.on("error", () => {
  console.error(`Could not start Bun from "${executable}". Install Bun 1.3.14 or set OPENCODE_BUN to its trusted absolute path.`)
  process.exitCode = 1
})
child.on("close", (code, signal) => {
  process.exitCode = code ?? (signal ? 130 : 1)
})
if (process.platform === "win32") {
  // On Windows the console delivers CTRL_C_EVENT to the child directly; killing it
  // immediately with SIGINT can cut SQLite/snapshot shutdown short.
  process.on("SIGTERM", () => child.kill("SIGTERM"))
} else {
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => child.kill(signal))
  }
}
