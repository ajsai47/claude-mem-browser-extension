export type SupportedSiteId = "chatgpt" | "claude" | "gemini" | "perplexity";

export interface ExtensionSettings {
  workerUrl: string;
  project: string;
  token: string;
  limit: number;
}

export const DEFAULT_WORKER_URL = "http://127.0.0.1:37777";
export const DEFAULT_LIMIT = 5;

export interface ClaudeMemObservation {
  id: number;
  project?: string;
  type?: string;
  title?: string;
  subtitle?: string;
  text?: string;
  narrative?: string;
  facts?: string[];
  created_at?: string;
  created_at_epoch?: number;
}

export interface SearchApiResponse {
  observations?: ClaudeMemObservation[];
  sessions?: unknown[];
  prompts?: unknown[];
  totalResults?: number;
  query?: string;
}

export interface SemanticContextResponse {
  context?: string;
  count?: number;
}

export interface TimelineContentPart {
  type?: string;
  text?: string;
}

export interface TimelineApiResponse {
  content?: TimelineContentPart[];
}

export interface HealthStatus {
  ok: boolean;
  offline: boolean;
  workerUrl: string;
  statusText: string;
  error?: string;
}

export interface RecallResult {
  ok: boolean;
  offline: boolean;
  project: string;
  query: string;
  observations: ClaudeMemObservation[];
  timelineText: string;
  formattedContext: string;
  error?: string;
}

export interface SaveMemoryResult {
  ok: boolean;
  offline: boolean;
  redactedText: string;
  error?: string;
}

export type RuntimeRequest =
  | { type: "GET_SETTINGS" }
  | { type: "SAVE_SETTINGS"; settings: Partial<ExtensionSettings> }
  | { type: "HEALTH" }
  | { type: "RECALL"; query: string; project?: string; limit?: number }
  | { type: "SEARCH"; query: string; project?: string; limit?: number }
  | { type: "SAVE_MEMORY"; text: string; title?: string; project?: string; site?: SupportedSiteId }
  | { type: "INSERT_CONTEXT"; context: string };

export type RuntimeResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string; offline?: boolean };
