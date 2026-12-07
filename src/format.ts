import chalk from "chalk"

const STATUS_COLORS: Record<string, (s: string) => string> = {
  active: chalk.green,
  completed: chalk.green,
  ready: chalk.green,
  succeeded: chalk.green,
  draft: chalk.yellow,
  in_progress: chalk.yellow,
  generating: chalk.yellow,
  queued: chalk.yellow,
  pending: chalk.yellow,
  running: chalk.yellow,
  stale: chalk.yellow,
  awaiting_confirmation: chalk.cyan,
  paused: chalk.blue,
  screened_out: chalk.red,
  failed: chalk.red,
  deleted: chalk.red,
  disabled: chalk.gray,
  cancelled: chalk.gray,
  canceled: chalk.gray,
  timed_out: chalk.gray,
}

export function colorStatus(status: string): string {
  const colorFn = STATUS_COLORS[status]
  return colorFn ? colorFn(status) : status
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null) return "-"
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return m > 0 ? `${m}m ${s}s` : `${s}s`
}
