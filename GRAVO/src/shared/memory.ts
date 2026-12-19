export const INITIAL_MEMORY_CATEGORIES = [
  'personal_fact',
  'preference',
  'project',
  'instruction',
  'event',
  'technical_knowledge',
  'fact'
] as const

export type MemoryCategory = (typeof INITIAL_MEMORY_CATEGORIES)[number] | (string & {})

export type MemoryStatus = 'pending' | 'approved' | 'archived' | 'expired' | 'deleted'

export type MemoryCandidateStatus = 'pending' | 'approved' | 'rejected' | 'deferred'

export type MemoryConflictStatus = 'none' | 'potential_conflict' | 'resolved'

export interface PersistedMemoryItem {
  id: string
  category: string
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
}

export interface PersistedMemoryCandidate {
  id: string
  category: string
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

export interface MemorySettings {
  extractionEnabled: boolean
  retrievalEnabled: boolean
  maxMemoriesPerPrompt: number
}

export const DEFAULT_MEMORY_SETTINGS: MemorySettings = {
  extractionEnabled: true,
  retrievalEnabled: true,
  maxMemoriesPerPrompt: 5
}

export const MEMORY_MIN_PER_PROMPT = 1
export const MEMORY_MAX_PER_PROMPT = 12
export const MEMORY_MAX_CONTENT_CHARS = 500
export const MEMORY_MAX_SEARCH_CHARS = 200

export interface MemoryRuntimeSnapshot {
  settings: MemorySettings
  approvedCount: number
  pendingCount: number
  extractionModel: string
  lastExtractionStatus: 'idle' | 'queued' | 'completed' | 'deferred' | 'failed'
}

export interface ListMemoryItemsRequest {
  category?: string
  search?: string
  limit?: number
  offset?: number
}

export interface ListMemoryCandidatesRequest {
  status?: MemoryCandidateStatus
  limit?: number
  offset?: number
}

export interface ApproveMemoryCandidateRequest {
  candidateId: string
  editedContent?: string
  category?: string
}

export interface ApproveMemoryCandidatesBatchRequest {
  candidateIds: string[]
}

export interface RejectMemoryCandidateRequest {
  candidateId: string
}

export interface UpdateMemoryItemRequest {
  id: string
  content?: string
  category?: string
}

export interface DeleteMemoryItemRequest {
  id: string
}

export interface ExtractConversationMemoryRequest {
  conversationId: string
}

export type UpdateMemorySettingsRequest = Partial<MemorySettings>

export interface ExplicitMemoryCommandRequest {
  commandText: string
  conversationId?: string
}

export interface ExplicitMemoryCommandResponse {
  handled: boolean
  action?: 'remember_queued' | 'forget_deleted' | 'none'
  candidate?: PersistedMemoryCandidate
  deletedCount?: number
  message: string
}
