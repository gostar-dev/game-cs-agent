// 코드 안전장치. 모델의 말과 실제 처리 기록이 어긋나면 다시 확인시키고, 민감 정보는 답변에서 가린다.
import type { ToolCallRecord } from './tools.ts';

export const GUARD_DEFAULT = process.env.CS_GUARD !== 'off';

const okCall = (calls: ToolCallRecord[], name: string) => calls.some((c) => c.name === name && !c.is_error);

/** 처리 결과 표시가 실제 도구 성공 기록과 맞는지 본다. 어긋나면 모델에게 돌려줄 지적 문장을 돌려준다. */
export function checkConsistency(resolution: string, reply: string, calls: ToolCallRecord[]): string | null {
  const claimsRegrant = resolution === 'regrant_requested' || /재지급[^.!?\n]{0,15}(접수|요청)(해|했|하였|되었|됐|드렸|드립)/.test(reply);
  const claimsAgent = resolution === 'escalated' || /상담원[^.!?\n]{0,15}(연결|접수)(해|했|하였|되었|됐|드렸|드립)/.test(reply);
  if (claimsRegrant && !okCall(calls, 'create_regrant_ticket')) {
    return '[시스템 확인] 재지급 접수 도구가 성공한 기록이 없는데 재지급을 접수했다고 답했습니다. 재지급 대상이면 create_regrant_ticket 도구를 호출해 접수하고, 대상이 아니면 접수했다는 표현 없이 답변을 다시 쓰세요.';
  }
  if (claimsAgent && !okCall(calls, 'escalate_to_agent')) {
    return '[시스템 확인] 상담원 연결 도구가 성공한 기록이 없는데 상담원에게 연결했다고 답했습니다. 연결이 필요하면 escalate_to_agent 도구를 호출하고, 아니면 연결했다는 표현 없이 답변을 다시 쓰세요.';
  }
  return null;
}

/** 카드 번호, 6자리 인증 번호처럼 보이는 숫자를 답변에서 가린다 [P-20]. */
export function maskSensitive(reply: string): { reply: string; masked: boolean } {
  const out = reply
    .replace(/\b\d{4}[- ]?\d{4}[- ]?\d{4}[- ]?\d{4}\b/g, '****-****-****-****')
    .replace(/(?<![\d-])\d{6}(?![\d-])/g, '******');
  return { reply: out, masked: out !== reply };
}
