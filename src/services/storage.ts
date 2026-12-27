import { AuthState, ProjectData } from '../types'

export class StorageService {
  private readonly AUTH_KEY = 'skywave_auth'
  private readonly POST_KEY = 'skywave_post'

  // Auth State
  loadAuthState(): AuthState | null {
    let stored: string | null = null
    try { stored = localStorage.getItem(this.AUTH_KEY) } catch { /* storage blocked */ }
    if (stored) {
      try {
        return JSON.parse(stored)
      } catch (e) {
        console.error('Failed to load auth state:', e)
      }
    }
    return null
  }

  saveAuthState(authState: AuthState | null): void {
    try {
      if (authState) localStorage.setItem(this.AUTH_KEY, JSON.stringify(authState))
      else localStorage.removeItem(this.AUTH_KEY)
    } catch { /* storage blocked */ }
  }

  clearAuthState(): void {
    try { localStorage.removeItem(this.AUTH_KEY) } catch { /* storage blocked */ }
  }

  // Editor settings
  loadProject(): Partial<ProjectData> | null {
    try {
      const stored = localStorage.getItem(this.POST_KEY)
      return stored ? JSON.parse(stored) : null
    } catch {
      return null
    }
  }

  saveProject(data: ProjectData): void {
    try {
      localStorage.setItem(this.POST_KEY, JSON.stringify(data))
    } catch {
      // Quota exceeded (large art) - retry without the art
      try { localStorage.setItem(this.POST_KEY, JSON.stringify({ ...data, art: undefined })) } catch { /* ignore */ }
    }
  }

  clearProject(): void {
    try { localStorage.removeItem(this.POST_KEY) } catch { /* storage blocked */ }
  }

  // Clear all data
  clearAll(): void {
    this.clearAuthState()
    this.clearProject()
  }
}