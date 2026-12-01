// Claude API 상담봇 (LLM_PROVIDER=anthropic, ANTHROPIC_API_KEY 필요).
// 도구를 쓰며 답을 찾고, 마지막 답은 구조화 출력(JSON 스키마)으로 받는다.
import Anthropic from '@anthropic-ai/sdk';
import { TOOLS, runTool, type ToolCallRecord } from './tools.ts';
import { DEFAULT_MODEL, POLICY, REPLY_SCHEMA, loadPrompt, normalizeReply, sessionInfo, type TurnOptions, type TurnResult, type Usage } from './agent.ts';

let client: Anthropic | null = null;
const getClient = () => (client ??= new Anthropic());

export async function runTurnAnthropic(o: TurnOptions): Promise<TurnResult> {
  const t0 = Date.now();
  const model = o.model ?? DEFAULT_MODEL;
  const system: Anthropic.Beta.BetaTextBlockParam[] = [
    // 바뀌지 않는 부분(지침+정책)을 앞에 두고 캐시한다. 세션마다 바뀌는 정보는 캐시 지점 뒤에 둔다.
    { type: 'text', text: loadPrompt(o.promptVariant) + '\n' + POLICY, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: sessionInfo(o.store, o.userId) },
  ];
  const messages = [...(o.history as Anthropic.Beta.BetaMessageParam[]), { role: 'user', content: o.userMessage } as Anthropic.Beta.BetaMessageParam];
  const usage: Usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const toolCalls: ToolCallRecord[] = [];
  let served = model, stop: string | null = null, calls = 0, fallbackUsed = false;
  const maxCalls = o.maxApiCalls ?? 6;

  while (true) {
    if (calls >= maxCalls) return finish({ reply: '확인이 길어져 상담원에게 연결해 드리겠습니다.', resolution: 'error', policy_refs: [] }, 'max_api_calls');
    calls++;
    const res = await getClient().beta.messages.create({
      model,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system,
      tools: TOOLS,
      messages,
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: REPLY_SCHEMA } },
    });
    served = res.model;
    stop = res.stop_reason;
    usage.input_tokens += res.usage.input_tokens;
    usage.output_tokens += res.usage.output_tokens;
    usage.cache_read_input_tokens += res.usage.cache_read_input_tokens ?? 0;
    usage.cache_creation_input_tokens += res.usage.cache_creation_input_tokens ?? 0;
    if ((res.usage.iterations ?? []).some((it: { type?: string }) => it.type === 'fallback_message')) fallbackUsed = true;

    if (res.stop_reason === 'refusal') {
      messages.push({ role: 'assistant', content: [{ type: 'text', text: '(답변 거절)' }] });
      return finish({ reply: '죄송합니다. 이 요청은 도와드릴 수 없습니다.', resolution: 'refused', policy_refs: [] });
    }
    const toolUses = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
    if (res.stop_reason === 'tool_use' && toolUses.length) {
      messages.push({ role: 'assistant', content: res.content });
      messages.push({ role: 'user', content: toolUses.map((tu) => {
        const r = runTool(o.store, o.userId, tu.name, (tu.input ?? {}) as Record<string, unknown>);
        toolCalls.push({ name: tu.name, input: tu.input, output: r.output, is_error: r.is_error });
        return { type: 'tool_result', tool_use_id: tu.id, content: JSON.stringify(r.output), is_error: r.is_error } as Anthropic.Beta.BetaToolResultBlockParam;
      }) });
      continue;
    }
    messages.push({ role: 'assistant', content: res.content });
    const text = res.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('');
    if (res.stop_reason === 'max_tokens') return finish({ reply: '답변을 만드는 중 문제가 생겼습니다. 상담원에게 연결해 드리겠습니다.', resolution: 'error', policy_refs: [] }, 'max_tokens');
    try { return finish(normalizeReply(JSON.parse(text))); } catch { return finish({ reply: text, resolution: 'error', policy_refs: [] }, 'json_parse'); }
  }

  function finish(out: { reply: string; resolution: TurnResult['resolution']; policy_refs: string[] }, formatError?: string): TurnResult {
    return { ...out, tool_calls: toolCalls, messages, usage, model: served, stop_reason: stop, api_calls: calls, latency_ms: Date.now() - t0,
      ...(formatError ? { format_error: formatError } : {}), ...(fallbackUsed ? { fallback_used: true } : {}) };
  }
}
