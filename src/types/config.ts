import { z } from "zod"

export const ApiConfigSchema = z.strictObject({
  base_url: z.string().url().default("https://api.mizzen.top"),
  site_url: z.string().url().default("https://mizzen.top"),
  timeout: z.number().int().min(1).max(120).default(30),
})

// Strict: a misspelled key (e.g. api.baseUrl) must fail instead of silently using the production default.
export const ConfigSchema = z.strictObject({
  api: ApiConfigSchema.prefault({}),
})

export type Config = z.infer<typeof ConfigSchema>
