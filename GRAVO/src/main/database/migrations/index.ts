import type { MigrationDefinition } from '../types'
import { initialSchemaMigration } from './001_initial_schema'
import { conversationalMemoryV2Migration } from './002_conversational_memory_v2'

export const DATABASE_MIGRATIONS: readonly MigrationDefinition[] = [
  initialSchemaMigration,
  conversationalMemoryV2Migration
]
