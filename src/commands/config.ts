import { Command } from "commander"
import { loadConfig, updateConfig, resetConfig } from "../config"
import { success, printJsonDocument, printKeyValue } from "../output"

export function registerConfigCommand(program: Command): void {
  const config = program
    .command("config")
    .description("Manage CLI configuration")

  config
    .command("show")
    .description("Show current configuration")
    .action(() => printJsonDocument(loadConfig()))

  config
    .command("set <key> <value>")
    .description("Set a configuration value (e.g., api.base_url, api.timeout)")
    .action((key: string, value: string) => {
      const cfg = updateConfig(key, value)
      success(`Set ${key} = ${value}`)
      printKeyValue([
        ["api.base_url", cfg.api.base_url],
        ["api.site_url", cfg.api.site_url],
        ["api.timeout", String(cfg.api.timeout)],
      ])
    })

  config
    .command("reset")
    .description("Reset configuration to defaults")
    .action(() => {
      resetConfig()
      success("Configuration reset to defaults")
    })
}
