import type {
  MemoryCandidateStatus,
  MemoryConflictStatus,
  MemoryStatus
} from '../../../shared/memory'

export type MessageRole = 'user' | 'assistant' | 'system' | 'tool'

export type MemoryCategory = string

export type { MemoryCandidateStatus, MemoryConflictStatus, MemoryStatus }

export type KnowledgeDocumentStatus = 'pending' | 'indexed' | 'reindexing' | 'failed' | 'deleted'

export interface ConversationRecord {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  archivedAt: string | null
  metadataJson: string | null
}

export interface MessageRecord {
  id: string
  conversationId: string
  role: MessageRole
  content: string
  createdAt: string
  sequenceNumber: number
  metadataJson: string | null
}

export interface MemoryItemRecord {
  id: string
  category: MemoryCategory
  content: string
  sourceConversationId: string | null
  confidence: number
  importanceScore: number
  version: number
  conflictStatus: MemoryConflictStatus
  supersededById: string | null
  createdAt: string
  updatedAt: string
  lastAccessedAt: string | null
  expiresAt: string | null
  status: MemoryStatus
  metadataJson: string | null
}

export interface MemoryCandidateRecord {
  id: string
  category: MemoryCategory
  content: string
  normalizedHash: string
  sourceConversationId: string | null
  sourceExcerpt: string | null
  confidence: number
  importanceScore: number
  status: MemoryCandidateStatus
  conflictWithMemoryId: string | null
  conflictReason: string | null
  createdAt: string
  updatedAt: string
  reviewedAt: string | null
  expiresAt: string | null
  approvedMemoryId: string | null
}

export interface MemoryAuditRecord {
  id: string
  entityType: 'memory_item' | 'memory_candidate' | 'memory_settings'
  entityId: string
  action: string
  previousValueJson: string | null
  newValueJson: string | null
  createdAt: string
}

export type MemoryExtractionJobStatus = 'pending' | 'completed' | 'deferred' | 'failed'

export interface MemoryExtractionJobRecord {
  conversationId: string
  lastMessageSeq: number
  status: MemoryExtractionJobStatus
  attempts: number
  lastError: string | null
  updatedAt: string
}

export interface KnowledgeDocumentRecord {
  id: string
  filename: string
  documentType: string
  sourceRef: string | null
  contentHash: string
  fileSize: number
  status: KnowledgeDocumentStatus
  createdAt: string
  updatedAt: string
  metadataJson: string | null
}

export interface DocumentChunkRecord {
  id: string
  documentId: string
  chunkIndex: number
  content: string
  tokenCount: number | null
  metadataJson: string | null
}

export interface PaginationParams {
  limit?: number
  offset?: number
}

export interface PaginatedResult<T> {
  items: readonly T[]
  total: number
  limit: number
  offset: number
  hasMore: boolean
}

export interface MigrationDefinition {
  version: number
  name: string
  up: (execSql: (sql: string) => void) => void
}

export interface MigrationRunSummary {
  appliedVersions: number[]
  currentVersion: number
}

export interface DatabaseHealth {
  ready: boolean
  schemaVersion: number
  journalMode: string
  foreignKeysEnabled: boolean
  errorMessage?: string
}
