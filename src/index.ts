import { Command } from "commander"
import { readFileSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { setClientVersion } from "./client"
import { maskApiKey, loadApiKey } from "./auth"
import { handleError } from "./errors"
import { registerAuthCommand } from "./commands/auth"
import { registerConfigCommand } from "./commands/config"
import { registerInterviewsCommand } from "./commands/interviews"
import { registerConversationsCommand } from "./commands/conversations"
import { registerOutlineCommand } from "./commands/questions"
import { registerInsightsCommand } from "./commands/insights"
import { registerMediaCommand } from "./commands/media"
import { registerWalletCommand } from "./commands/wallet"
import { registerPersonaCommand } from "./commands/persona"
import { registerFgdCommand } from "./commands/fgd"
import { checkForUpdate, runUpdateWorkerIfRequested } from "./update-notifier"
import { setUpdateNotice, updateWarningMessage, warning, wasUpdateNoticeIncluded } from "./output"

function loadVersion(): string {
  const pkgPath = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json")
  return (JSON.parse(readFileSync(pkgPath, "utf-8")) as { version: string }).version
}

function buildStatusLine(): string {
  // Help text must still render (and `auth set-key` still run) when credentials are broken.
  let key: string | null
  try {
    key = loadApiKey()
  } catch (err) {
    return (err as Error).message
  }
  return key ? `Authenticated (${maskApiKey(key)})` : "Not configured. Run: mizzen-cli auth set-key <your-api-key>"
}

function createProgram(version: string): Command {
  setClientVersion(version)

  const program = new Command()
    .name("mizzen-cli")
    .description(`Mizzen CLI — Manage interviews, study guides, conversation data and personas\n\n  ${buildStatusLine()}`)
    .version(version, "-v, --version")

  registerAuthCommand(program)
  registerInterviewsCommand(program)
  registerOutlineCommand(program)
  registerConversationsCommand(program)
  registerInsightsCommand(program)
  registerMediaCommand(program)
  registerPersonaCommand(program)
  registerFgdCommand(program)
  registerWalletCommand(program)
  registerConfigCommand(program)

  return program
}

async function main(): Promise<void> {
  if (await runUpdateWorkerIfRequested()) return

  const version = loadVersion()
  const update = checkForUpdate(version)
  if (update) {
    setUpdateNotice(update)
    process.once("exit", () => {
      if (!wasUpdateNoticeIncluded()) warning(updateWarningMessage(update))
    })
  }

  const program = createProgram(version)
  await program.parseAsync(process.argv)
}

// Command actions throw; every error is reported here in one place.
main().catch(handleError)
