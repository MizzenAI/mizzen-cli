import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** Run the CLI in a throwaway HOME so broken local files never fall back to production defaults. */
async function runWithHome(files: Record<string, string>, args: string[]) {
  const home = mkdtempSync(join(tmpdir(), "mizzen-home-"))
  mkdirSync(join(home, ".mizzen"))
  for (const [name, content] of Object.entries(files)) writeFileSync(join(home, ".mizzen", name), content)
  const env: Record<string, string | undefined> = { ...process.env, HOME: home, CI: "1" }
  delete env["MIZZEN_API_KEY"]
  const cli = Bun.spawn([process.execPath, "src/index.ts", ...args], { cwd: process.cwd(), env, stdout: "pipe", stderr: "pipe" })
  const [stderr, exitCode] = await Promise.all([new Response(cli.stderr).text(), cli.exited])
  return { stderr, exitCode }
}

describe("broken local files fail closed", () => {
  test("invalid config.json exits 1 and points at config reset", async () => {
    const { stderr, exitCode } = await runWithHome({ "config.json": "{not json" }, ["interview", "list"])
    expect(exitCode).toBe(1)
    expect(stderr).toContain("config.json")
    expect(stderr).toContain("mizzen-cli config reset")
  })

  test("config values failing the schema are rejected, not replaced by defaults", async () => {
    const { stderr, exitCode } = await runWithHome({ "config.json": JSON.stringify({ api: { timeout: 0 } }) }, ["interview", "list"])
    expect(exitCode).toBe(1)
    expect(stderr).toContain("api.timeout")
  })

  test("a misspelled api key is reported instead of using the production default", async () => {
    const { stderr, exitCode } = await runWithHome(
      { "config.json": JSON.stringify({ api: { baseUrl: "https://api.example.test" } }) }, ["interview", "list"])
    expect(exitCode).toBe(1)
    expect(stderr).toContain("baseUrl")
    expect(stderr).toContain("mizzen-cli config reset")
  })

  test("the legacy output section written by CLI <= 0.2 is still accepted", async () => {
    const legacy = { api: { base_url: "http://127.0.0.1:9", site_url: "https://mizzen.top", timeout: 1 }, output: { format: "table", color: true } }
    const { stderr } = await runWithHome({ "config.json": JSON.stringify(legacy) }, ["config", "show"])
    expect(stderr).not.toContain("Invalid")
  })

  test.each(["{oops mk_secret_fragment", "null", JSON.stringify({ api_key: 1 })])(
    "unusable credentials.json %s exits 1 with a set-key hint and never echoes the file",
    async (content) => {
      const { stderr, exitCode } = await runWithHome({ "credentials.json": content }, ["auth", "status"])
      expect(exitCode).toBe(1)
      expect(stderr).toContain("credentials.json")
      expect(stderr).toContain("auth set-key")
      expect(stderr).not.toContain("mk_secret_fragment")
      expect(stderr).not.toContain("TypeError")
    },
  )
})
