import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, chmodSync } from "node:fs"
import { join } from "node:path"
import { getConfigDir } from "./config"

const CREDENTIALS_FILE = "credentials.json"

interface Credentials {
  api_key: string
}

function getCredentialsPath(): string {
  return join(getConfigDir(), CREDENTIALS_FILE)
}

export function saveApiKey(apiKey: string): void {
  const dir = getConfigDir()
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
  }
  const filePath = getCredentialsPath()
  const data: Credentials = { api_key: apiKey }
  writeFileSync(filePath, JSON.stringify(data, null, 2), { encoding: "utf-8", mode: 0o600 })

  try {
    chmodSync(filePath, 0o600)
  } catch {
    // chmod may fail on some systems
  }
}

export function loadApiKey(): string | null {
  // Environment variable takes precedence
  const envKey = process.env["MIZZEN_API_KEY"]
  if (envKey && envKey.length > 0) {
    return envKey
  }

  const filePath = getCredentialsPath()
  if (!existsSync(filePath)) {
    return null
  }

  let parsed: Partial<Credentials>
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf-8")) as Partial<Credentials>
  } catch (err) {
    throw new Error(`Invalid ${filePath}: ${err instanceof Error ? err.message : String(err)}. Run: mizzen-cli auth set-key <your-api-key>`)
  }
  if (typeof parsed.api_key !== "string" || !parsed.api_key) {
    throw new Error(`Invalid ${filePath}: missing api_key. Run: mizzen-cli auth set-key <your-api-key>`)
  }
  return parsed.api_key
}

export function clearApiKey(): void {
  const filePath = getCredentialsPath()
  if (existsSync(filePath)) {
    unlinkSync(filePath)
  }
}

export function maskApiKey(key: string): string {
  if (key.length <= 12) return key
  const prefix = key.slice(0, 8)
  const suffix = key.slice(-4)
  return `${prefix}...${suffix}`
}
