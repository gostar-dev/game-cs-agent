// 1M 토큰당 달러 (Claude API 공식 요금, 2026-11 기준). 캐시 쓰기는 입력의 1.25배, 캐시 읽기는 0.1배.
export const PRICES: Record<string, { in: number; out: number }> = {
  'claude-opus-5-5': { in: 4, out: 20 },
  'claude-sonnet-5-5': { in: 2, out: 10 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5 },
};

export interface Usage { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }

export function costUsd(model: string, u: Usage): number | null {
  // 로컬 모델(Ollama, 이름에 ':' 태그가 붙음)은 API 요금이 없다
  if (model.includes(':')) return 0;
  const p = PRICES[model];
  if (!p) return null;
  const input = u.input_tokens * p.in + (u.cache_creation_input_tokens ?? 0) * p.in * 1.25 + (u.cache_read_input_tokens ?? 0) * p.in * 0.1;
  return (input + u.output_tokens * p.out) / 1_000_000;
}
