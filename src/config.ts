import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { ConfigSchema, type Config } from "./types/config"

const CONFIG_DIR = join(homedir(), ".mizzen")
const CONFIG_FILE = join(CONFIG_DIR, "config.json")
const CONFIG_KEYS = ["api.base_url", "api.site_url", "api.timeout"] as const
const RESET_HINT = ". Fix it or run: mizzen-cli config reset"

function ensureConfigDir(): void {
  if (!existsSync(CONFIG_DIR)) {
    mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 })
  }
}

function validate(raw: unknown, source: string, hint = ""): Config {
  const result = ConfigSchema.safeParse(raw)
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")
    throw new Error(`Invalid ${source}: ${issues}${hint}`)
  }
  return result.data
}

function saveConfig(config: unknown): Config {
  ensureConfigDir()
  const validated = validate(config, "config")
  writeFileSync(CONFIG_FILE, JSON.stringify(validated, null, 2), { encoding: "utf-8", mode: 0o600 })
  return validated
}

export function loadConfig(): Config {
  if (!existsSync(CONFIG_FILE)) return saveConfig({})

  // Fail loudly: silently falling back to defaults would point a broken config at production.
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(CONFIG_FILE, "utf-8"))
  } catch (err) {
    throw new Error(`Invalid ${CONFIG_FILE}: ${err instanceof Error ? err.message : String(err)}${RESET_HINT}`)
  }
  // CLI <= 0.2 wrote a top-level `output` section that no longer exists; drop it instead of rejecting.
  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && "output" in parsed) {
    parsed = Object.fromEntries(Object.entries(parsed).filter(([key]) => key !== "output"))
  }
  return validate(parsed, CONFIG_FILE, RESET_HINT)
}

export function resetConfig(): Config {
  return saveConfig({})
}

export function updateConfig(key: string, value: string): Config {
  if (!(CONFIG_KEYS as readonly string[]).includes(key)) {
    throw new Error(`Unknown config key: ${key}. Valid keys: ${CONFIG_KEYS.join(", ")}`)
  }
  const field = key.slice("api.".length)
  const config = loadConfig()
  return saveConfig({ ...config, api: { ...config.api, [field]: field === "timeout" ? Number(value) : value } })
}

export function getConfigDir(): string {
  return CONFIG_DIR
}
