import type { MemoryItemRecord } from '../database/types'
import { computeNormalizedMemoryHash, tokenizeMemoryText } from './memoryScoring'

export interface ConflictDetectionResult {
  isDuplicate: boolean
  duplicateOfId: string | null
  hasConflict: boolean
  conflictWithId: string | null
  conflictReason: string | null
}

function jaccardSimilarity(aTokens: readonly string[], bTokens: readonly string[]): number {
  if (aTokens.length === 0 || bTokens.length === 0) return 0
  const setA = new Set(aTokens)
  const setB = new Set(bTokens)
  let intersection = 0
  for (const tok of setA) {
    if (setB.has(tok)) intersection += 1
  }
  const union = setA.size + setB.size - intersection
  return union > 0 ? intersection / union : 0
}

const OPPOSING_PREFERENCE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['dark', 'light'],
  ['minimal', 'detailed'],
  ['concise', 'verbose'],
  ['local', 'cloud'],
  ['typescript', 'javascript'],
  ['enable', 'disable'],
  ['always', 'never']
]

function hasPolarityConflict(aText: string, bText: string): boolean {
  const lowerA = aText.toLowerCase()
  const lowerB = bText.toLowerCase()
  for (const [left, right] of OPPOSING_PREFERENCE_PAIRS) {
    if (
      (lowerA.includes(left) && lowerB.includes(right)) ||
      (lowerA.includes(right) && lowerB.includes(left))
    ) {
      return true
    }
  }
  return false
}

export function detectMemoryDuplicateOrConflict(
  candidateContent: string,
  candidateCategory: string,
  existingApproved: readonly MemoryItemRecord[]
): ConflictDetectionResult {
  const candidateHash = computeNormalizedMemoryHash(candidateContent)
  const candidateTokens = tokenizeMemoryText(candidateContent)

  for (const existing of existingApproved) {
    if (existing.status !== 'approved') continue

    if (computeNormalizedMemoryHash(existing.content) === candidateHash) {
      return {
        isDuplicate: true,
        duplicateOfId: existing.id,
        hasConflict: false,
        conflictWithId: null,
        conflictReason: null
      }
    }

    const existingTokens = tokenizeMemoryText(existing.content)
    const similarity = jaccardSimilarity(candidateTokens, existingTokens)
    if (similarity >= 0.82 && existing.category === candidateCategory) {
      return {
        isDuplicate: true,
        duplicateOfId: existing.id,
        hasConflict: false,
        conflictWithId: null,
        conflictReason: null
      }
    }

    if (
      existing.category === candidateCategory &&
      similarity >= 0.25 &&
      hasPolarityConflict(candidateContent, existing.content)
    ) {
      return {
        isDuplicate: false,
        duplicateOfId: null,
        hasConflict: true,
        conflictWithId: existing.id,
        conflictReason: `Potential conflict with existing approved ${existing.category} memory.`
      }
    }
  }

  return {
    isDuplicate: false,
    duplicateOfId: null,
    hasConflict: false,
    conflictWithId: null,
    conflictReason: null
  }
}
