import { test, expect } from "bun:test"
import { isLeanMode, leanMcpEnabled, leanSkillsEnabled } from "@/session/system"
import { isLeanToolAllowed, leanToolDescription } from "@/tool/registry"

test("leanToolDescription adapts bash guidance to detected shell", () => {
  expect(leanToolDescription("bash", "powershell")).toContain("; if ($?) { ... }")
  expect(leanToolDescription("bash", "powershell")).toContain("PowerShell 5.1")

  expect(leanToolDescription("bash", "pwsh")).toContain("PowerShell 7+")
  expect(leanToolDescription("bash", "pwsh")).toContain("&&")
  expect(leanToolDescription("bash", "pwsh")).not.toContain("; if ($?)")

  expect(leanToolDescription("bash", "cmd")).toContain("cmd.exe")
  expect(leanToolDescription("bash", "cmd")).toContain("&&")
  expect(leanToolDescription("bash", "cmd")).not.toContain("; if ($?)")

  expect(leanToolDescription("bash", "bash")).toContain("&&")
  expect(leanToolDescription("bash", "bash")).not.toContain("PowerShell")
  expect(leanToolDescription("bash", "zsh")).toContain("&&")
  expect(leanToolDescription("bash", undefined)).toContain("&&")
})

test("isLeanToolAllowed keeps 6 core tools + invalid, and adds skill only when enabled", () => {
  for (const id of ["invalid", "bash", "read", "edit", "write", "grep", "glob"]) {
    expect(isLeanToolAllowed(id)).toBe(true)
    expect(isLeanToolAllowed(id, { withSkills: true })).toBe(true)
  }
  expect(isLeanToolAllowed("skill")).toBe(false)
  expect(isLeanToolAllowed("skill", { withSkills: true })).toBe(true)
  expect(isLeanToolAllowed("task")).toBe(false)
  expect(isLeanToolAllowed("webfetch")).toBe(false)
  expect(isLeanToolAllowed("custom_plugin_tool")).toBe(false)
})

test("lean env helpers parse OPENCODE_LOCAL_LEAN, WITH_SKILLS, and WITH_MCP consistently", () => {
  const savedLean = process.env.OPENCODE_LOCAL_LEAN
  const savedSkills = process.env.OPENCODE_LOCAL_WITH_SKILLS
  const savedMcp = process.env.OPENCODE_LOCAL_WITH_MCP
  try {
    delete process.env.OPENCODE_LOCAL_LEAN
    delete process.env.OPENCODE_LOCAL_WITH_SKILLS
    delete process.env.OPENCODE_LOCAL_WITH_MCP
    expect(isLeanMode()).toBe(false)
    expect(leanSkillsEnabled()).toBe(false)
    expect(leanMcpEnabled()).toBe(false)

    process.env.OPENCODE_LOCAL_LEAN = "1"
    process.env.OPENCODE_LOCAL_WITH_SKILLS = "true"
    process.env.OPENCODE_LOCAL_WITH_MCP = "yes"
    expect(isLeanMode()).toBe(true)
    expect(leanSkillsEnabled()).toBe(true)
    expect(leanMcpEnabled()).toBe(true)

    process.env.OPENCODE_LOCAL_LEAN = "0"
    process.env.OPENCODE_LOCAL_WITH_SKILLS = "0"
    process.env.OPENCODE_LOCAL_WITH_MCP = "false"
    expect(isLeanMode()).toBe(false)
    expect(leanSkillsEnabled()).toBe(false)
    expect(leanMcpEnabled()).toBe(false)
  } finally {
    if (savedLean === undefined) delete process.env.OPENCODE_LOCAL_LEAN
    else process.env.OPENCODE_LOCAL_LEAN = savedLean
    if (savedSkills === undefined) delete process.env.OPENCODE_LOCAL_WITH_SKILLS
    else process.env.OPENCODE_LOCAL_WITH_SKILLS = savedSkills
    if (savedMcp === undefined) delete process.env.OPENCODE_LOCAL_WITH_MCP
    else process.env.OPENCODE_LOCAL_WITH_MCP = savedMcp
  }
})
