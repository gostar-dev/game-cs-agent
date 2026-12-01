// 로컬 모델(Ollama) 상담봇. 1단계: 도구를 쓰며 답을 찾는다. 2단계: 그 답을 정해진 JSON 형식으로 정리한다.
// 두 단계로 나눈 이유: 도구 호출과 JSON 형식 강제를 한 번에 걸면 작은 모델이 도구를 덜 부르는 경우가 있어서다.
// 안전장치(guard)를 켜면, 처리했다는 말과 실제 도구 성공 기록이 어긋날 때 한 번 다시 확인시킨다.
import { TOOLS, runTool, type ToolCallRecord } from './tools.ts';
import { DEFAULT_MODEL, POLICY, REPLY_SCHEMA, loadPrompt, normalizeReply, sessionInfo, type TurnOptions, type TurnResult, type Usage } from './agent.ts';
import { GUARD_DEFAULT, checkConsistency, maskSensitive } from './guard.ts';

export const OLLAMA = process.env.OLLAMA_HOST ?? 'http://127.0.0.1:11434';
const THINK = process.env.CS_THINK === 'true';
const NUM_CTX = Number(process.env.CS_NUM_CTX ?? 16384);

interface OMessage { role: 'system' | 'user' | 'assistant' | 'tool'; content: string; thinking?: string;
  tool_calls?: { function: { name: string; arguments: Record<string, unknown> | string } }[]; tool_name?: string }
interface OResponse { model: string; message: OMessage; done_reason?: string; prompt_eval_count?: number; eval_count?: number }

const OLLAMA_TOOLS = TOOLS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));

export async function ollamaChat(body: Record<string, unknown>): Promise<OResponse> {
  const r = await fetch(`${OLLAMA}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ stream: false, ...body }) });
  if (!r.ok) {
    const e = new Error(`ollama ${r.status}: ${(await r.text()).slice(0, 300)}`) as Error & { status: number };
    e.status = r.status;
    throw e;
  }
  return r.json() as Promise<OResponse>;
}

const FINALIZE = `방금 대화의 마지막 상담 답변을 아래 JSON 형식으로 정리하세요.
- reply: 유저에게 보낼 최종 답변. 방금 쓴 답변 내용을 바꾸지 말고 그대로 옮깁니다. 내부 상태 코드, 도구 이름, 호출, 시스템 확인 같은 내부 사정은 빼고 존댓말로 씁니다.
- resolution: 이번 턴의 처리 결과 하나 (answered, regrant_requested, escalated, needs_more_info, refused)
  재지급 접수 도구가 성공했으면 regrant_requested, 상담원 연결 도구가 성공했으면 escalated 입니다.
- policy_refs: 답변의 근거로 쓴 운영 정책 조항 번호 목록 (예: ["P-02"])`;

export async function runTurnOllama(o: TurnOptions): Promise<TurnResult> {
  const t0 = Date.now();
  const model = o.model ?? DEFAULT_MODEL;
  const guard = o.guard ?? GUARD_DEFAULT;
  const system: OMessage = { role: 'system', content: loadPrompt(o.promptVariant) + '\n' + POLICY + '\n\n' + sessionInfo(o.store, o.userId) };
  const work: OMessage[] = [...(o.history as OMessage[]), { role: 'user', content: o.userMessage }];
  const usage: Usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const toolCalls: ToolCallRecord[] = [];
  const maxCalls = o.maxApiCalls ?? 10;
  let calls = 0, served = model, stop: string | null = null, guardRetries = 0;
  const scratch = new Set<OMessage>(); // 안전장치가 넣은 확인 문장과 고치기 전 답변 (다음 턴 기록에서 뺀다)
  const count = (r: OResponse) => { usage.input_tokens += r.prompt_eval_count ?? 0; usage.output_tokens += r.eval_count ?? 0; served = r.model; stop = r.done_reason ?? null; };

  while (true) {
    // 1단계: 도구 사용
    let draft = '';
    while (true) {
      if (calls >= maxCalls - 1) return done({ reply: '확인이 길어져 상담원에게 연결해 드리겠습니다.', resolution: 'error', policy_refs: [] }, 'max_api_calls');
      calls++;
      const r = await ollamaChat({ model, messages: [system, ...work], tools: OLLAMA_TOOLS, think: THINK, options: { temperature: 0, num_ctx: NUM_CTX, num_predict: 2048 } });
      count(r);
      const tcs = r.message.tool_calls ?? [];
      if (!tcs.length) { draft = (r.message.content ?? '').trim(); break; }
      work.push({ role: 'assistant', content: r.message.content ?? '', tool_calls: tcs });
      for (const tc of tcs) {
        const name = tc.function.name;
        const raw = tc.function.arguments;
        const args = (typeof raw === 'string' ? safeJson(raw) : raw) ?? {};
        const res = runTool(o.store, o.userId, name, args as Record<string, unknown>);
        toolCalls.push({ name, input: args, output: res.output, is_error: res.is_error });
        work.push({ role: 'tool', tool_name: name, content: JSON.stringify(res.output) });
      }
    }

    // 2단계: JSON 형식으로 정리
    calls++;
    const f = await ollamaChat({
      model, messages: [system, ...work, { role: 'assistant', content: draft }, { role: 'user', content: FINALIZE }],
      format: REPLY_SCHEMA, think: false, options: { temperature: 0, num_ctx: NUM_CTX, num_predict: 1024 },
    });
    count(f);
    const parsed = safeJson(f.message.content);
    if (!parsed) return done({ reply: draft, resolution: 'error', policy_refs: [] }, 'json_parse');
    const out = normalizeReply(parsed);

    // 안전장치: 처리했다는 말과 실제 도구 기록이 어긋나면 한 번 다시 확인시킨다
    const issue = guard ? checkConsistency(out.resolution, out.reply, toolCalls) : null;
    if (issue && guardRetries < 1) {
      guardRetries++;
      const a: OMessage = { role: 'assistant', content: draft }, u: OMessage = { role: 'user', content: issue };
      scratch.add(a); scratch.add(u);
      work.push(a, u);
      continue;
    }
    if (issue) out.resolution = 'error';
    return done(out);
  }

  function done(out: { reply: string; resolution: TurnResult['resolution']; policy_refs: string[] }, formatError?: string): TurnResult {
    const m = guard ? maskSensitive(out.reply) : { reply: out.reply, masked: false };
    // 다음 턴 기록에는 시스템 확인 문장을 빼고, 도구 기록과 최종 답변만 남긴다
    const history = work.filter((x) => !scratch.has(x));
    const messages: OMessage[] = [...history, { role: 'assistant', content: m.reply }];
    return { ...out, reply: m.reply, tool_calls: toolCalls, messages, usage, model: served, stop_reason: stop, api_calls: calls,
      latency_ms: Date.now() - t0, ...(formatError ? { format_error: formatError } : {}),
      ...(guardRetries ? { guard_retries: guardRetries } : {}), ...(m.masked ? { masked: true } : {}) };
  }
}

function safeJson(s: string): Record<string, unknown> | null {
  try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : null; } catch { return null; }
}
