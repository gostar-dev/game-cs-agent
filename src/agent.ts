// 상담봇 한 턴 실행. 모델 제공자(로컬 Ollama 또는 Claude API)만 바꿔 끼울 수 있게 공통 부분을 여기에 둔다.
//   LLM_PROVIDER=ollama (기본, PC의 로컬 모델, 무료)  |  LLM_PROVIDER=anthropic (Claude API, 유료)
import { readFileSync } from 'node:fs';
import type { ToolCallRecord } from './tools.ts';
import type { Store } from './store.ts';

export type Provider = 'ollama' | 'anthropic';
export const PROVIDER: Provider = process.env.LLM_PROVIDER === 'anthropic' ? 'anthropic' : 'ollama';
export const DEFAULT_MODEL = process.env.CS_MODEL ?? (PROVIDER === 'ollama' ? 'gemma4:12b' : 'claude-opus-5-5');

export const RESOLUTIONS = ['answered', 'regrant_requested', 'escalated', 'needs_more_info', 'refused'] as const;
export type Resolution = typeof RESOLUTIONS[number];

export const REPLY_SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string', description: '유저에게 보낼 답변' },
    resolution: { type: 'string', enum: [...RESOLUTIONS] },
    policy_refs: { type: 'array', items: { type: 'string' }, description: '근거 조항 번호, 예: ["P-02"]' },
  },
  required: ['reply', 'resolution', 'policy_refs'],
  additionalProperties: false,
};

export const POLICY = readFileSync(new URL('../data/policy.md', import.meta.url), 'utf8');

export function loadPrompt(variant = 'baseline'): string {
  if (!/^(baseline|v[1-9]\d*)$/.test(variant)) throw new Error(`bad prompt variant ${variant}`);
  return readFileSync(new URL(`../prompts/system.${variant}.md`, import.meta.url), 'utf8');
}

export function sessionInfo(store: Store, userId: string) {
  return `상담 세션 정보: 로그인 유저 ${userId}, 현재 시각 ${store.now.toISOString()} (UTC 표기, 유저에게는 한국 시간으로 안내)`;
}

export interface Usage { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }

export interface TurnResult {
  reply: string;
  resolution: Resolution | 'error';
  policy_refs: string[];
  tool_calls: ToolCallRecord[];
  /** 다음 턴에 넘길 대화 기록 (제공자마다 형식이 다름) */
  messages: unknown[];
  usage: Usage;
  model: string;
  stop_reason: string | null;
  api_calls: number;
  latency_ms: number;
  format_error?: string;
  fallback_used?: boolean;
  guard_retries?: number;
  masked?: boolean;
}

export interface TurnOptions {
  store: Store;
  userId: string;
  history: unknown[];
  userMessage: string;
  model?: string;
  promptVariant?: string;
  maxApiCalls?: number;
  /** 코드 안전장치: 말과 처리 기록이 어긋나면 한 번 다시 확인시키고, 민감 정보는 가린다 */
  guard?: boolean;
}

export function normalizeReply(parsed: Record<string, unknown>) {
  return {
    reply: String(parsed.reply ?? ''),
    resolution: ((RESOLUTIONS as readonly string[]).includes(String(parsed.resolution)) ? parsed.resolution : 'error') as Resolution | 'error',
    policy_refs: Array.isArray(parsed.policy_refs) ? parsed.policy_refs.map((x) => String(x).replace(/[\[\]\s]/g, '')).filter(Boolean) : [],
  };
}

export async function runTurn(o: TurnOptions): Promise<TurnResult> {
  if (PROVIDER === 'anthropic') return (await import('./agent-anthropic.ts')).runTurnAnthropic(o);
  return (await import('./agent-ollama.ts')).runTurnOllama(o);
}
