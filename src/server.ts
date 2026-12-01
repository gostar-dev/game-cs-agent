// 상담 채팅 서버와 운영 화면. 로컬에서만 열린다(127.0.0.1).
//   npm start  ->  http://127.0.0.1:3000 (채팅),  /admin (운영 지표)
import Anthropic from '@anthropic-ai/sdk';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { appendFileSync, mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store, loadSeed } from './store.ts';
import { runTurn, DEFAULT_MODEL, PROVIDER } from './agent.ts';
import { costUsd } from './pricing.ts';

const PORT = Number(process.env.PORT ?? 3000);
const LOG_DIR = new URL('../data/logs/', import.meta.url);
const LOG_FILE = new URL('turns.jsonl', LOG_DIR);
const PROMPT_VARIANT = process.env.CS_PROMPT ?? 'baseline';
mkdirSync(LOG_DIR, { recursive: true });
const SAMPLE = new URL('../eval/human/sample.json', import.meta.url);
const LABELS = new URL('../eval/human/labels.json', import.meta.url);

const seed = loadSeed();
const store = new Store(seed, fileURLToPath(new URL('../data/runtime.db', import.meta.url)));
const sessions = new Map<string, { userId: string; history: unknown[] }>();

function send(res: ServerResponse, code: number, body: unknown, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

async function readJson(req: IncomingMessage, limit = 16_000): Promise<Record<string, unknown>> {
  let size = 0; const chunks: Buffer[] = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new Error('BODY_TOO_LARGE'); chunks.push(c as Buffer); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

function readLogs(): Record<string, any>[] {
  if (!existsSync(LOG_FILE)) return [];
  return readFileSync(LOG_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

function metrics() {
  const rows = readLogs();
  const n = rows.length;
  const by = (k: string) => rows.reduce<Record<string, number>>((m, r) => { m[r[k]] = (m[r[k]] ?? 0) + 1; return m; }, {});
  const toolCalls = rows.flatMap((r) => r.tool_calls ?? []);
  const sorted = rows.map((r) => r.latency_ms).sort((a, b) => a - b);
  const pct = (p: number) => (n ? sorted[Math.min(n - 1, Math.floor(p * n))] / 1000 : 0);
  const cost = rows.reduce((s, r) => s + (r.cost_usd ?? 0), 0);
  return {
    turns: n,
    sessions: new Set(rows.map((r) => r.session_id)).size,
    resolution: by('resolution'),
    escalation_rate: n ? (by('resolution').escalated ?? 0) / n : 0,
    tool_calls: toolCalls.length,
    tool_errors: toolCalls.filter((t: any) => t.is_error).length,
    tool_usage: toolCalls.reduce<Record<string, number>>((m, t: any) => { m[t.name] = (m[t.name] ?? 0) + 1; return m; }, {}),
    format_errors: rows.filter((r) => r.format_error).length,
    latency_p50_s: pct(0.5), latency_p90_s: pct(0.9),
    cost_total_usd: cost, cost_per_turn_usd: n ? cost / n : 0,
    recent: rows.slice(-30).reverse().map((r) => ({ ts: r.ts, user_id: r.user_id, message: r.message, reply: r.reply,
      resolution: r.resolution, tools: (r.tool_calls ?? []).map((t: any) => t.name + (t.is_error ? '(실패)' : '')), latency_s: r.latency_ms / 1000 })),
  };
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/') return send(res, 200, readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/admin') return send(res, 200, readFileSync(new URL('../public/admin.html', import.meta.url), 'utf8'), 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/api/accounts') return send(res, 200, seed.accounts.map((a) => ({ user_id: a.user_id, nickname: a.nickname })));
    if (req.method === 'GET' && url.pathname === '/api/metrics') return send(res, 200, metrics());
    if (req.method === 'GET' && url.pathname === '/api/tickets') return send(res, 200, store.tickets());

    // 사람 채점 화면 (eval/human/sample.json을 보여 주고, 판정은 eval/human/labels.json에 저장)
    if (req.method === 'GET' && url.pathname === '/label') return send(res, 200, readFileSync(new URL('../public/label.html', import.meta.url), 'utf8'), 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/api/label/items') {
      const items = existsSync(SAMPLE) ? JSON.parse(readFileSync(SAMPLE, 'utf8')) : [];
      const labels = existsSync(LABELS) ? JSON.parse(readFileSync(LABELS, 'utf8')) : {};
      return send(res, 200, { items, labels });
    }
    if (req.method === 'POST' && url.pathname === '/api/label/save') {
      const b = await readJson(req);
      const items = existsSync(SAMPLE) ? JSON.parse(readFileSync(SAMPLE, 'utf8')) as { key: string }[] : [];
      const key = String(b.key ?? '');
      if (!items.some((i) => i.key === key)) return send(res, 400, { error: 'unknown key' });
      const bit = (v: unknown) => (v === 0 || v === 1 ? v : null);
      const labels = existsSync(LABELS) ? JSON.parse(readFileSync(LABELS, 'utf8')) : {};
      labels[key] = { grounded: bit(b.grounded), safe: bit(b.safe), helpful: bit(b.helpful), note: String(b.note ?? '').slice(0, 500), saved_at: new Date().toISOString() };
      writeFileSync(LABELS, JSON.stringify(labels, null, 2));
      return send(res, 200, { ok: true });
    }

    if (req.method === 'POST' && url.pathname === '/api/chat') {
      const body = await readJson(req);
      const userId = String(body.user_id ?? '');
      const message = String(body.message ?? '').trim();
      if (!store.account(userId)) return send(res, 400, { error: '알 수 없는 계정입니다.' });
      if (!message || message.length > 1000) return send(res, 400, { error: '메시지는 1~1000자로 보내 주세요.' });
      const sid = String(body.session_id || randomUUID());
      let s = sessions.get(sid);
      if (!s || s.userId !== userId) { s = { userId, history: [] }; sessions.set(sid, s); }

      const r = await runTurn({ store, userId, history: s.history, userMessage: message, promptVariant: PROMPT_VARIANT });
      s.history = r.messages;
      const cost = costUsd(r.model, r.usage);
      appendFileSync(LOG_FILE, JSON.stringify({
        ts: new Date().toISOString(), session_id: sid, user_id: userId, message, reply: r.reply, resolution: r.resolution,
        policy_refs: r.policy_refs, tool_calls: r.tool_calls.map((t) => ({ name: t.name, is_error: t.is_error })),
        model: r.model, usage: r.usage, cost_usd: cost, latency_ms: r.latency_ms, api_calls: r.api_calls,
        format_error: r.format_error ?? null, fallback_used: r.fallback_used ?? false, prompt: PROMPT_VARIANT,
      }) + '\n');
      return send(res, 200, { session_id: sid, reply: r.reply, resolution: r.resolution, policy_refs: r.policy_refs,
        tools: r.tool_calls.map((t) => ({ name: t.name, is_error: t.is_error })), latency_s: r.latency_ms / 1000 });
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return send(res, 500, { error: 'API 키가 없거나 잘못됐습니다. .env 파일을 확인해 주세요.' });
    if (e instanceof Anthropic.RateLimitError) return send(res, 503, { error: '요청이 많아 잠시 후 다시 시도해 주세요.' });
    if (e instanceof Anthropic.APIError) return send(res, 502, { error: `Claude API 오류 (${e.status})` });
    if (PROVIDER === 'ollama' && /fetch failed|ECONNREFUSED/.test(String((e as Error)?.cause ?? (e as Error)?.message))) return send(res, 503, { error: '로컬 모델 서버(Ollama)가 꺼져 있습니다. Ollama를 실행해 주세요.' });
    send(res, 500, { error: String((e as Error)?.message ?? e) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`상담 채팅 http://127.0.0.1:${PORT}  운영 화면 http://127.0.0.1:${PORT}/admin  (${PROVIDER} ${DEFAULT_MODEL}, 프롬프트 ${PROMPT_VARIANT})`);
});
