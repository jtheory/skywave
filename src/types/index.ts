export interface AuthState {
  handle: string
  appPassword: string
  session?: any
}

export interface Post {
  uri: string
  cid: string
  author: {
    did: string
    handle: string
    displayName?: string
  }
  record: {
    text: string
    createdAt: string
    reply?: {
      root: { uri: string; cid: string }
      parent: { uri: string; cid: string }
    }
  }
  embed?: any
  indexedAt: string
}

/** Editor settings persisted between visits (never the audio itself). */
export interface ProjectData {
  persona: 'music' | 'visual' | 'podcast'
  templateId: string
  aspect: string
  title: string
  subtitle: string
  accent: string | null // null = auto from art
  postText: string
  captionsSrt: string
  art?: string // downscaled JPEG data URL
}
