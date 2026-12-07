import { Command } from "commander"
import { registerPersonaAssetCommands } from "./assets"
import { registerPersonaSampleCommands } from "./samples"
import { registerPersonaLifecycleCommands } from "./lifecycle"
import { registerPersonaChatCommands } from "./chat"
import { registerPersonaResearchCommands } from "./research"
import { registerPersonaTaskCommands } from "./tasks"

export function registerPersonaCommand(program: Command): void {
  const persona = program
    .command("persona")
    .description("Manage personas — assets, samples, builds, grouping, chat, batch research and tasks")

  registerPersonaAssetCommands(persona)
  registerPersonaSampleCommands(persona)
  registerPersonaLifecycleCommands(persona)
  registerPersonaChatCommands(persona)
  registerPersonaResearchCommands(persona)
  registerPersonaTaskCommands(persona)
}
