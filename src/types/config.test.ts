import { describe, expect, test } from "bun:test"
import { ConfigSchema } from "./config"

const DEFAULT_API = {
  base_url: "https://api.mizzen.top",
  site_url: "https://mizzen.top",
  timeout: 30,
}

describe("ConfigSchema defaults", () => {
  test("empty config fills every api default", () => {
    expect(ConfigSchema.parse({})).toEqual({ api: DEFAULT_API })
  })

  test("partial api section keeps custom values and fills the rest", () => {
    expect(ConfigSchema.parse({ api: { timeout: 5 } })).toEqual({ api: { ...DEFAULT_API, timeout: 5 } })
  })

  test("empty api section fills every api default", () => {
    expect(ConfigSchema.parse({ api: {} })).toEqual({ api: DEFAULT_API })
  })

  test("invalid values are still rejected", () => {
    expect(() => ConfigSchema.parse({ api: { timeout: 0 } })).toThrow()
    expect(() => ConfigSchema.parse({ api: { base_url: "not a url" } })).toThrow()
  })

  test("unknown keys are rejected so a typo never falls back to production", () => {
    expect(() => ConfigSchema.parse({ api: { baseUrl: "https://api.example.test" } })).toThrow()
    expect(() => ConfigSchema.parse({ apii: {} })).toThrow()
  })
})
