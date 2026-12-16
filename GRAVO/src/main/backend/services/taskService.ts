import type { IpcError, TaskRuntimeStatus } from '../../../shared/ipc'

export interface TaskService {
  getStatus(): TaskRuntimeStatus
  createTask(goal: string): IpcError
}

export function createTaskService(): TaskService {
  return {
    getStatus(): TaskRuntimeStatus {
      return {
        available: false,
        state: 'unavailable',
        reason: 'Autonomous task execution and PC control are not implemented in Phase 2.'
      }
    },

    createTask(_goal: string): IpcError {
      void _goal
      return {
        code: 'NOT_IMPLEMENTED',
        service: 'tasks',
        message: 'Autonomous task execution is not implemented yet.'
      }
    }
  }
}
