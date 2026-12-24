/** Parse a JSON flag value that must be an object; errors name the flag. */
export function parseJsonObject(raw: string, flag: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw new Error(`Invalid ${flag} JSON: ${err instanceof Error ? err.message : String(err)}`)
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${flag} must be a JSON object`)
  }
  return parsed as Record<string, unknown>
}
