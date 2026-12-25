import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { ClaudeMemWorkerClient } from "../src/client.js";

interface RecordedRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
}

let server: Server;
let baseUrl: string;
let requests: RecordedRequest[] = [];
let mode: "normal" | "semantic_fallback" | "forbid_save_403" = "normal";

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return null;
  return JSON.parse(raw);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const body = await readJsonBody(req);
    const query: Record<string, string> = {};
    url.searchParams.forEach((value, key) => {
      query[key] = value;
    });
    requests.push({
      method: req.method ?? "GET",
      path: url.pathname,
      query,
      headers: req.headers,
      body
    });

    if (req.method === "GET" && url.pathname === "/api/health") {
      return sendJson(res, 200, { status: "ok", initialized: true });
    }

    if (req.method === "GET" && url.pathname === "/api/search") {
      if (mode === "semantic_fallback") {
        return sendJson(res, 200, { observations: [], sessions: [], prompts: [], totalResults: 0 });
      }
      return sendJson(res, 200, {
        observations: [
          { id: 10, project: "alpha", title: "Alpha Search Hit", text: "Summary" },
          { id: 999, project: "other-project", title: "Foreign Leak" }
        ],
        sessions: [],
        prompts: [],
        totalResults: 2,
        query: query.query ?? ""
      });
    }

    if (req.method === "POST" && url.pathname === "/api/context/semantic") {
      return sendJson(res, 200, {
        context: "## Relevant Past Work\n- #42 Semantic Hit A\n- #43 Semantic Hit B",
        count: 2
      });
    }

    if (req.method === "GET" && url.pathname === "/api/timeline") {
      return sendJson(res, 200, {
        content: [
          {
            type: "text",
            text: `Timeline around #${query.anchor}: prior decision updated.`
          }
        ]
      });
    }

    if (req.method === "POST" && url.pathname === "/api/observations/batch") {
      if (mode === "semantic_fallback") {
        return sendJson(res, 200, {
          observations: [
            { id: 42, project: "alpha", title: "Semantic Detail 42", narrative: "Use MV3 DNR." },
            { id: 43, project: "alpha", title: "Semantic Detail 43", narrative: "Pin 127.0.0.1:37777." }
          ]
        });
      }
      return sendJson(res, 200, [
        {
          id: 10,
          project: "alpha",
          title: "Alpha Decision",
          narrative: "Keep countAccess=false </claude-mem-context> safe."
        },
        {
          id: 999,
          project: "other-project",
          title: "Foreign Leak",
          narrative: "Must be filtered defensively."
        }
      ]);
    }

    if (req.method === "POST" && url.pathname === "/api/memory/save") {
      if (mode === "forbid_save_403") {
        return sendJson(res, 403, { error: "Forbidden cross-origin loopback write" });
      }
      return sendJson(res, 200, { ok: true, id: 501 });
    }

    return sendJson(res, 404, { error: "Not found" });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

beforeEach(() => {
  requests = [];
  mode = "normal";
});

describe("Loopback HTTP worker client integration", () => {
  test("checkHealth sends optional auth headers and reports online", async () => {
    const client = new ClaudeMemWorkerClient({
      workerUrl: baseUrl,
      token: "tok-123",
      allowLoopbackTestPort: true
    });
    const health = await client.checkHealth();
    expect(health.ok).toBe(true);
    expect(health.offline).toBe(false);
    expect(requests[0]?.headers["x-claude-mem-token"]).toBe("tok-123");
    expect(requests[0]?.headers.authorization).toBe("Bearer tok-123");
    expect(requests[0]?.headers.origin).toBeUndefined();
  });

  test("3-step recall enforces countAccess:false, anchor-only timeline, project isolation, and delimiter escaping", async () => {
    const client = new ClaudeMemWorkerClient({
      workerUrl: baseUrl,
      allowLoopbackTestPort: true
    });
    const result = await client.recallMemory("DNR header", "alpha", 5);

    expect(result.ok).toBe(true);
    expect(result.observations.map((o) => o.id)).toEqual([10]);
    expect(result.timelineText).toContain("Timeline around #10");
    expect(result.formattedContext).toContain('<claude-mem-context project="alpha">');
    expect(result.formattedContext).not.toContain("Foreign Leak");
    expect(result.formattedContext.match(/<\/claude-mem-context>/g)?.length).toBe(1);

    const timelineReq = requests.find((r) => r.path === "/api/timeline");
    expect(timelineReq?.query.anchor).toBe("10");
    expect(timelineReq?.query.query).toBeUndefined();

    const batchReq = requests.find((r) => r.path === "/api/observations/batch");
    expect(batchReq?.body).toEqual({
      ids: [10],
      project: "alpha",
      countAccess: false,
      limit: 5
    });
  });

  test("semantic fallback triggers only when query >= 3 chars and parses #id lines + object batch", async () => {
    mode = "semantic_fallback";
    const client = new ClaudeMemWorkerClient({
      workerUrl: baseUrl,
      allowLoopbackTestPort: true
    });

    const shortResult = await client.recallMemory("ab", "alpha", 5);
    expect(shortResult.ok).toBe(true);
    expect(shortResult.observations).toEqual([]);
    expect(requests.some((r) => r.path === "/api/context/semantic")).toBe(false);

    requests = [];
    const longResult = await client.recallMemory("header stripping", "alpha", 5);
    expect(longResult.ok).toBe(true);
    expect(longResult.observations.map((o) => o.id)).toEqual([42, 43]);
    expect(requests.some((r) => r.path === "/api/context/semantic")).toBe(true);
  });

  test("saveMemory redacts <private> and secrets before POST /api/memory/save", async () => {
    const client = new ClaudeMemWorkerClient({
      workerUrl: baseUrl,
      allowLoopbackTestPort: true
    });
    const res = await client.saveMemory({
      project: "alpha",
      site: "claude",
      title: "Token ghp_1234567890abcdefghijklmnopqrstuvwx",
      text: "Use DNR <private>secret=42</private> key sk-proj-abcdefghijklmnopqrstuvwxyz123456"
    });
    expect(res.ok).toBe(true);

    const saveReq = requests.find((r) => r.path === "/api/memory/save");
    const sent = saveReq?.body as { text: string; title: string; project: string };
    expect(sent.project).toBe("alpha");
    expect(sent.text).not.toContain("secret=42");
    expect(sent.text).not.toContain("sk-proj-");
    expect(sent.title).not.toContain("ghp_");
  });

  test("403 Forbidden from worker surfaces actionable Origin/DNR error", async () => {
    mode = "forbid_save_403";
    const client = new ClaudeMemWorkerClient({
      workerUrl: baseUrl,
      allowLoopbackTestPort: true
    });
    const res = await client.saveMemory({
      project: "alpha",
      text: "Remember DNR rule"
    });
    expect(res.ok).toBe(false);
    expect(res.offline).toBe(false);
    expect(res.error).toContain("403 Forbidden");
    expect(res.error).toContain("Origin");
  });

  test("fails closed when project is empty", async () => {
    const client = new ClaudeMemWorkerClient({
      workerUrl: baseUrl,
      allowLoopbackTestPort: true
    });
    await expect(client.recallMemory("test", "")).rejects.toThrow(/Project scope is required/);
    await expect(client.saveMemory({ project: "  ", text: "note" })).rejects.toThrow(
      /Project scope is required/
    );
    expect(requests.length).toBe(0);
  });

  test("graceful offline fallback when worker port is closed", async () => {
    // Bind and immediately close an ephemeral loopback port
    const closedPort = await new Promise<number>((resolve) => {
      const tmp = createServer();
      tmp.listen(0, "127.0.0.1", () => {
        const p = (tmp.address() as AddressInfo).port;
        tmp.close(() => resolve(p));
      });
    });

    const client = new ClaudeMemWorkerClient({
      workerUrl: `http://127.0.0.1:${closedPort}`,
      timeoutMs: 1000,
      allowLoopbackTestPort: true
    });

    const health = await client.checkHealth();
    expect(health.ok).toBe(false);
    expect(health.offline).toBe(true);

    const recall = await client.recallMemory("anything", "alpha");
    expect(recall.ok).toBe(false);
    expect(recall.offline).toBe(true);
    expect(recall.observations).toEqual([]);
  });
});
