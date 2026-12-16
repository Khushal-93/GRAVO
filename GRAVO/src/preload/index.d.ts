import type { GravoBridgeApi } from '../shared/ipc'

declare global {
  interface Window {
    gravo?: GravoBridgeApi
  }
}
