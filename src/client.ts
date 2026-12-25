import {
  clampLimit,
  filterObservationsByProject,
  formatRecalledContext,
  parseObservationIdsFromText,
  redactSecretsAndPrivate,
  requireProject,
  validateWorkerUrl
} from "./sanitize.js";
import type {
  ClaudeMemObservation,
  HealthStatus,
  RecallResult,
  SaveMemoryResult,
  SearchApiResponse,
  SemanticContextResponse,
  SupportedSiteId,
  TimelineApiResponse
} from "./types.js";

export interface ClaudeMemClientOptions {
  workerUrl?: string;
  token?: string;
  timeoutMs?: number;
  allowLoopbackTestPort?: boolean;
}

class WorkerHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function isNetworkOfflineError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err instanceof WorkerHttpError) return false;
  const msg = err.message.toLowerCase();
  return (
    err.name === "AbortError" ||
    err.name === "TypeError" ||
    msg.includes("fetch") ||
    msg.includes("network") ||
    msg.includes("econnrefused") ||
    msg.includes("failed to fetch") ||
    msg.includes("unable to connect")
  );
}

export class ClaudeMemWorkerClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly timeoutMs: number;

  constructor(options: ClaudeMemClientOptions = {}) {
    this.baseUrl = validateWorkerUrl(options.workerUrl ?? "http://127.0.0.1:37777", {
      allowLoopbackTestPort: options.allowLoopbackTestPort
    });
    this.token = (options.token ?? "").trim();
    this.timeoutMs = options.timeoutMs ?? 5000;
  }

  private buildHeaders(withJsonBody: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: "application/json"
    };
    if (withJsonBody) {
      headers["Content-Type"] = "application/json";
    }
    if (this.token) {
      headers["X-Claude-Mem-Token"] = this.token;
      headers.Authorization = `Bearer ${this.token}`;
    }
    return headers;
  }

  private async requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const hasBody = init.body !== undefined;
      const response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: {
          ...this.buildHeaders(hasBody),
          ...(init.headers as Record<string, string> | undefined)
        },
        signal: controller.signal
      });

      if (!response.ok) {
        const bodyText = await response.text().catch(() => "");
        if (response.status === 403) {
          throw new WorkerHttpError(
            403,
            `Worker rejected request with 403 Forbidden (check Origin/Referer DNR rule or loopback token). ${bodyText}`.trim()
          );
        }
        throw new WorkerHttpError(
          response.status,
          `Claude-Mem worker returned HTTP ${response.status}: ${bodyText || response.statusText}`
        );
      }

      return (await response.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async checkHealth(): Promise<HealthStatus> {
    try {
      await this.requestJson<Record<string, unknown>>("/api/health", { method: "GET" });
      return {
        ok: true,
        offline: false,
        workerUrl: this.baseUrl,
        statusText: "Connected to local Claude-Mem worker"
      };
    } catch (err) {
      const offline = isNetworkOfflineError(err);
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        offline,
        workerUrl: this.baseUrl,
        statusText: offline ? "Claude-Mem worker offline (start local worker on 127.0.0.1:37777)" : message,
        error: message
      };
    }
  }

  /**
   * Step 1: Index discovery via GET /api/search?format=json
   * Step 1b fallback: POST /api/context/semantic only when query.trim().length >= 3 and search yielded 0 rows.
   */
  async searchIndex(query: string, project: string, limit?: number): Promise<{
    ids: number[];
    observations: ClaudeMemObservation[];
  }> {
    const safeProject = requireProject(project);
    const safeLimit = clampLimit(limit);
    const trimmedQuery = query.trim();

    const params = new URLSearchParams({
      format: "json",
      project: safeProject,
      limit: String(safeLimit)
    });
    if (trimmedQuery) {
      params.set("query", trimmedQuery);
    }

    const searchData = await this.requestJson<SearchApiResponse>(`/api/search?${params.toString()}`, {
      method: "GET"
    });
    const scopedObs = filterObservationsByProject(searchData.observations ?? [], safeProject);
    const ids = scopedObs
      .map((o) => o.id)
      .filter((id): id is number => Number.isSafeInteger(id) && id > 0)
      .slice(0, safeLimit);

    if (ids.length > 0 || trimmedQuery.length < 3) {
      return { ids, observations: scopedObs.slice(0, safeLimit) };
    }

    // Step 1b: Semantic fallback when keyword search returns empty and query >= 3 chars
    const semanticData = await this.requestJson<SemanticContextResponse>("/api/context/semantic", {
      method: "POST",
      body: JSON.stringify({
        q: trimmedQuery,
        project: safeProject,
        limit: safeLimit,
        format: "index"
      })
    });
    const parsedIds = parseObservationIdsFromText(semanticData.context ?? "", safeLimit);
    return { ids: parsedIds, observations: [] };
  }

  /**
   * Step 2: Chronological timeline around an anchor ID (anchor mutually exclusive with query).
   */
  async getTimeline(anchorId: number, project: string, depthBefore = 2, depthAfter = 2): Promise<string> {
    const safeProject = requireProject(project);
    if (!Number.isSafeInteger(anchorId) || anchorId <= 0) {
      return "";
    }
    const params = new URLSearchParams({
      anchor: String(anchorId),
      project: safeProject,
      depth_before: String(depthBefore),
      depth_after: String(depthAfter)
    });
    const data = await this.requestJson<TimelineApiResponse>(`/api/timeline?${params.toString()}`, {
      method: "GET"
    });
    const firstText = data.content?.find((part) => part.type === "text" && typeof part.text === "string")?.text;
    return firstText ? firstText.trim() : "";
  }

  /**
   * Step 3: Batch fetch full observations with countAccess: false and defensive project filtering.
   * Tolerates both [...] and { observations: [...] }.
   */
  async getObservationsBatch(
    ids: readonly number[],
    project: string,
    limit?: number
  ): Promise<ClaudeMemObservation[]> {
    const safeProject = requireProject(project);
    const safeLimit = clampLimit(limit);
    const cleanIds = ids.filter((id) => Number.isSafeInteger(id) && id > 0).slice(0, safeLimit);
    if (cleanIds.length === 0) {
      return [];
    }

    const raw = await this.requestJson<ClaudeMemObservation[] | { observations?: ClaudeMemObservation[] }>(
      "/api/observations/batch",
      {
        method: "POST",
        body: JSON.stringify({
          ids: cleanIds,
          project: safeProject,
          countAccess: false,
          limit: safeLimit
        })
      }
    );

    const rows = Array.isArray(raw) ? raw : Array.isArray(raw?.observations) ? raw.observations : [];
    return filterObservationsByProject(rows, safeProject).slice(0, safeLimit);
  }

  /**
   * Full 3-step progressive disclosure recall:
   * 1) /api/search?format=json (+ /api/context/semantic fallback if query >= 3 chars)
   * 2) /api/timeline around top anchor ID (anchor only, never query)
   * 3) /api/observations/batch with countAccess: false & project isolation
   */
  async recallMemory(query: string, project: string, limit?: number): Promise<RecallResult> {
    const safeProject = requireProject(project);
    const safeLimit = clampLimit(limit);
    const trimmedQuery = query.trim();

    try {
      const step1 = await this.searchIndex(trimmedQuery, safeProject, safeLimit);
      if (step1.ids.length === 0) {
        return {
          ok: true,
          offline: false,
          project: safeProject,
          query: trimmedQuery,
          observations: [],
          timelineText: "",
          formattedContext: ""
        };
      }

      const anchorId = step1.ids[0]!;
      const [timelineText, batchObservations] = await Promise.all([
        this.getTimeline(anchorId, safeProject).catch(() => ""),
        this.getObservationsBatch(step1.ids, safeProject, safeLimit)
      ]);

      const finalObservations = batchObservations.length > 0 ? batchObservations : step1.observations;
      const formattedContext =
        finalObservations.length > 0 || timelineText
          ? formatRecalledContext(safeProject, finalObservations, timelineText)
          : "";

      return {
        ok: true,
        offline: false,
        project: safeProject,
        query: trimmedQuery,
        observations: finalObservations,
        timelineText,
        formattedContext
      };
    } catch (err) {
      const offline = isNetworkOfflineError(err);
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        offline,
        project: safeProject,
        query: trimmedQuery,
        observations: [],
        timelineText: "",
        formattedContext: "",
        error: offline
          ? "Claude-Mem local worker is offline (start it on http://127.0.0.1:37777)."
          : message
      };
    }
  }

  /**
   * Opt-in durable memory save via POST /api/memory/save after redacting <private> & secrets.
   */
  async saveMemory(params: {
    text: string;
    title?: string;
    project: string;
    site?: SupportedSiteId;
  }): Promise<SaveMemoryResult> {
    const safeProject = requireProject(params.project);
    const rawText = params.text.trim();
    if (!rawText) {
      return {
        ok: false,
        offline: false,
        redactedText: "",
        error: "Cannot save an empty memory note."
      };
    }

    const redactedText = redactSecretsAndPrivate(rawText);
    const redactedTitle = params.title ? redactSecretsAndPrivate(params.title.trim()) : undefined;

    try {
      await this.requestJson<Record<string, unknown>>("/api/memory/save", {
        method: "POST",
        body: JSON.stringify({
          text: redactedText,
          ...(redactedTitle ? { title: redactedTitle } : {}),
          project: safeProject,
          metadata: {
            source: "claude-mem-browser-extension",
            ...(params.site ? { site: params.site } : {})
          }
        })
      });
      return {
        ok: true,
        offline: false,
        redactedText
      };
    } catch (err) {
      const offline = isNetworkOfflineError(err);
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        offline,
        redactedText,
        error: offline
          ? "Claude-Mem local worker is offline (start it on http://127.0.0.1:37777)."
          : message
      };
    }
  }
}
