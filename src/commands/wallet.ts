import { Command } from "commander"
import { ApiError, getClient } from "../client"
import { handleError } from "../errors"
import { printJsonDocument, printKeyValue } from "../output"
import type { WalletResponse } from "../types/api"

function formatCredits(value: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: 2 })
}

export function registerWalletCommand(program: Command): void {
  program
    .command("credits")
    .description("Show the workspace credit balance")
    .option("--json", "Output raw JSON")
    .action(async (opts: { json?: boolean }) => {
      try {
        const data = await getClient().get<WalletResponse>("/wallet")
        if (opts.json) {
          printJsonDocument(data)
          return
        }
        printKeyValue([
          ["可用积分", formatCredits(data.effective_credits)],
          ["积分总额", formatCredits(data.credits)],
          ["冻结积分", formatCredits(data.frozen_credits)],
          ["未结算消耗", formatCredits(data.unbilled_credits)],
          ["赠送积分", formatCredits(data.bonus_credits)],
          ["赠送到期", data.bonus_expires_at ?? "-"],
        ])
      } catch (err) {
        if (err instanceof ApiError && err.code === "api_scope_missing") {
          process.stderr.write("This API key lacks the billing:read scope. Create a key with billing access.\n")
        }
        handleError(err)
      }
    })
}
