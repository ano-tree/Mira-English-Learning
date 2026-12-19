import type { DatabaseSync } from "node:sqlite"
import type { Profile } from "../../../../packages/plugin/src/core/types.ts"
import { readProfile, writeProfile } from "./repository.ts"

export const MAX_GOAL_LENGTH = 1000

export class GoalError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = "GoalError"
    this.code = code
  }
}

export function getGoal(db: DatabaseSync): Profile {
  return readProfile(db)
}

export function saveGoal(db: DatabaseSync, goal: unknown, now: () => Date = () => new Date()): Profile {
  const text = String(goal ?? "")
    .replace(/\r\n/g, "\n")
    .trim()
  if (!text) throw new GoalError("INVALID_GOAL", "学习目标不能为空。")
  if (text.length > MAX_GOAL_LENGTH) {
    throw new GoalError("GOAL_TOO_LONG", `学习目标不能超过 ${MAX_GOAL_LENGTH} 个字符。`)
  }
  const updatedAt = now().toISOString()
  writeProfile(db, text, updatedAt)
  return readProfile(db)
}
