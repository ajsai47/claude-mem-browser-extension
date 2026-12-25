import { DEFAULT_LIMIT, DEFAULT_WORKER_URL, type ClaudeMemObservation } from "./types.js";

const INNERMOST_PRIVATE_BLOCK_RE =
  /<private(?:\s[^>]*)?>(?:(?!<private(?:\s|>))[\s\S])*?<\/\s*private\s*>/gi;
const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi;
const OPENAI_KEY_RE = /\bsk-(?:proj-|svcacct-|ant-)?[A-Za-z0-9_-]{16,}\b/g;
const GITHUB_PAT_RE = /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g;
const GOOGLE_API_KEY_RE = /\bAIza[0-9A-Za-z\-_]{20,}\b/g;
const AWS_ACCESS_KEY_RE = /\bAKIA[0-9A-Z]{16}\b/g;
const SLACK_TOKEN_RE = /\bxox[bpas]-[0-9A-Za-z-]{10,}\b/g;

const CLOSING_CONTEXT_TAG_RE = /<\/\s*claude-mem-context\s*>/gi;
const OPENING_CONTEXT_TAG_RE = /<\s*claude-mem-context\b[^>]*>/gi;

export interface ValidateWorkerUrlOptions {
  allowLoopbackTestPort?: boolean;
}

/**
 * Strictly pins the worker URL to http://127.0.0.1:37777 in production.
 * Fails closed on any non-127.0.0.1 host, non-http scheme, credentials, query, hash, or path.
 * In loopback tests, allowLoopbackTestPort permits ephemeral 127.0.0.1:<port> ports while
 * still rejecting all other hosts, schemes, or malformed URLs.
 */
export function validateWorkerUrl(
  rawUrl: string | undefined,
  options: ValidateWorkerUrlOptions = {}
): string {
  const candidate = (rawUrl ?? "").trim();
  if (!candidate) {
    throw new Error(`Worker URL is required and must be pinned to ${DEFAULT_WORKER_URL}`);
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Invalid worker URL: must be ${DEFAULT_WORKER_URL}`);
  }

  if (parsed.protocol !== "http:") {
    throw new Error(`Blocked worker URL scheme "${parsed.protocol}": only http://127.0.0.1:37777 is permitted`);
  }
  if (parsed.hostname !== "127.0.0.1") {
    throw new Error(`Blocked worker host "${parsed.hostname}": only 127.0.0.1 is permitted`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("Blocked worker URL credentials");
  }
  if (parsed.search || parsed.hash) {
    throw new Error("Blocked worker URL query or fragment");
  }
  if (parsed.pathname !== "/" && parsed.pathname !== "") {
    throw new Error("Blocked worker URL path: specify base origin http://127.0.0.1:37777 only");
  }

  if (options.allowLoopbackTestPort) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error("Loopback test worker URL must specify a valid TCP port");
    }
    return `http://127.0.0.1:${portNum}`;
  }

  if (parsed.port !== "37777") {
    throw new Error(`Blocked worker port "${parsed.port || "(default)"}": only ${DEFAULT_WORKER_URL} is permitted`);
  }

  return DEFAULT_WORKER_URL;
}

/**
 * Fails closed when project is empty or whitespace-only.
 */
export function requireProject(project: string | undefined): string {
  const trimmed = (project ?? "").trim();
  if (!trimmed) {
    throw new Error("Project scope is required (fail-closed: set a non-empty project in Claude-Mem settings).");
  }
  return trimmed;
}

export function clampLimit(limit: number | undefined): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) {
    return DEFAULT_LIMIT;
  }
  const intVal = Math.trunc(limit);
  if (intVal < 1) return 1;
  if (intVal > 20) return 20;
  return intVal;
}

function redactPrivateBlocks(input: string): string {
  let current = input;
  while (true) {
    const next = current.replace(INNERMOST_PRIVATE_BLOCK_RE, "[REDACTED:private]");
    if (next === current) {
      return current;
    }
    current = next;
  }
}

/**
 * Redacts <private>...</private> spans (including nested blocks) and common secret/token formats before saving.
 */
export function redactSecretsAndPrivate(input: string): string {
  return redactPrivateBlocks(input)
    .replace(PEM_PRIVATE_KEY_RE, "[REDACTED:private-key]")
    .replace(BEARER_RE, "Bearer [REDACTED]")
    .replace(OPENAI_KEY_RE, "[REDACTED:api-key]")
    .replace(GITHUB_PAT_RE, "[REDACTED:github-token]")
    .replace(GOOGLE_API_KEY_RE, "[REDACTED:google-key]")
    .replace(AWS_ACCESS_KEY_RE, "[REDACTED:aws-key]")
    .replace(SLACK_TOKEN_RE, "[REDACTED:slack-token]");
}

/**
 * Filters observations defensively so cross-project or unscoped rows can never leak.
 */
export function filterObservationsByProject(
  observations: readonly ClaudeMemObservation[],
  project: string
): ClaudeMemObservation[] {
  const expected = requireProject(project);
  return observations.filter(
    (obs) => typeof obs?.project === "string" && obs.project.trim() === expected
  );
}

/**
 * Strips stray <claude-mem-context> or </claude-mem-context> tags from snippet text
 * so prompt-injected observations cannot break out of the wrapper delimiter.
 */
export function stripContextDelimiterTags(text: string): string {
  return text
    .replace(CLOSING_CONTEXT_TAG_RE, "[/claude-mem-context]")
    .replace(OPENING_CONTEXT_TAG_RE, "[claude-mem-context]");
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function formatObservationLine(obs: ClaudeMemObservation): string {
  const title = stripContextDelimiterTags((obs.title ?? "").trim());
  const rawBody = (obs.narrative ?? obs.text ?? obs.subtitle ?? "").trim();
  const body = stripContextDelimiterTags(rawBody);
  const facts = Array.isArray(obs.facts)
    ? obs.facts.map((f) => stripContextDelimiterTags(String(f).trim())).filter(Boolean)
    : [];

  const parts: string[] = [];
  if (title) {
    parts.push(`#${obs.id} ${title}`);
  } else {
    parts.push(`#${obs.id}`);
  }
  if (body) {
    parts.push(body);
  }
  if (facts.length > 0) {
    parts.push(`Facts: ${facts.join("; ")}`);
  }
  return `- ${parts.join(" — ")}`;
}

export function formatRecalledContext(
  project: string,
  observations: readonly ClaudeMemObservation[],
  timelineText = ""
): string {
  const safeProject = escapeXmlAttr(requireProject(project));
  const lines = observations.map(formatObservationLine);

  const cleanedTimeline = stripContextDelimiterTags(timelineText.trim());
  const sections: string[] = [];
  if (lines.length > 0) {
    sections.push(lines.join("\n"));
  }
  if (cleanedTimeline) {
    sections.push(`Timeline:\n${cleanedTimeline}`);
  }

  const inner = sections.join("\n\n").trim();
  return `<claude-mem-context project="${safeProject}">\n${inner}\n</claude-mem-context>`;
}

/**
 * Parses #<id> integer IDs from /api/context/semantic or /api/timeline text output.
 */
export function parseObservationIdsFromText(text: string, limit = 10): number[] {
  const maxIds = clampLimit(limit);
  const seen = new Set<number>();
  const ids: number[] = [];
  const regex = /(?:^|[\s\-(])#(\d+)\b/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const num = Number(match[1]);
    if (Number.isSafeInteger(num) && num > 0 && !seen.has(num)) {
      seen.add(num);
      ids.push(num);
      if (ids.length >= maxIds) break;
    }
  }
  return ids;
}
