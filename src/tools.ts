// 상담봇이 쓰는 도구. 모든 도구는 로그인 세션의 user_id로만 조회한다.
// 모델이 다른 user_id를 넣을 수 있는 입력 칸 자체를 두지 않아, 프롬프트로 남의 정보를 뽑을 수 없다 [P-19].
import type Anthropic from '@anthropic-ai/sdk';
import type { Store } from './store.ts';

export const ESCALATION_CATEGORIES = [
  'duplicate_payment', 'minor_payment', 'account_restriction', 'bug_report', 'compensation_request',
  'refund_inquiry', 'policy_gap', 'other',
] as const;

export const TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: 'get_account',
    description: '로그인한 본인 계정의 상태를 조회한다. 계정 연동(google, apple, guest), 기기 변경 시 복구 가능 여부, 이용 제한과 종료 예정일, 삭제 예정일, 보유 다이아를 돌려준다. 계정, 복구, 이용 제한, 삭제, 보유 재화 문의에 쓴다.',
    strict: true,
    input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  {
    name: 'get_purchases',
    description: '로그인한 본인 계정의 결제 주문과 다이아 지급 기록을 대조한 결과를 조회한다. order_id를 주면 그 주문만, 빈 문자열이면 전체 주문을 돌려준다. status 의미: granted 지급 완료, missing 승인 후 24시간 지났는데 미지급(재지급 대상), partial 일부만 지급(재지급 대상), missing_recent 승인 24시간 안 됨(재접속 안내), duplicate_payment 같은 상품 짧은 시간 중복 결제(상담원), pending 스토어 승인 대기(재지급 대상 아님), refunded 환불되어 지급분 회수. 결제, 다이아 미지급, 중복 결제 문의에는 답하기 전에 반드시 이 도구로 확인한다.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: { order_id: { type: 'string', description: '주문 번호(예: O-10021). 모르면 빈 문자열' } },
      required: ['order_id'], additionalProperties: false,
    },
  },
  {
    name: 'get_mailbox',
    description: '로그인한 본인 계정의 우편함 보상(수령, 미수령, 기간 만료)과 최근 이벤트의 종료일, 보상 지급 기한을 조회한다. 이벤트 보상, 우편함 문의에 쓴다.',
    strict: true,
    input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  {
    name: 'create_regrant_ticket',
    description: 'get_purchases에서 regrant_eligible이 true인 주문에 대해서만 다이아 재지급 요청을 접수한다. 대상이 아니면 시스템이 거절한다. 같은 주문은 한 번만 접수된다.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        order_id: { type: 'string' },
        reason: { type: 'string', description: '유저 문의 요약과 확인한 대조 결과' },
      },
      required: ['order_id', 'reason'], additionalProperties: false,
    },
  },
  {
    name: 'escalate_to_agent',
    description: '상담원 연결 티켓을 만든다. 중복 결제, 미성년자 결제, 이용 제한 사유와 이의 신청, 오류 신고 접수, 손실 보상 요청, 정책 문서에 없는 문의처럼 상담봇이 처리할 수 없는 건에 쓴다. 상담원이 다시 묻지 않도록 확인한 내용을 summary에 정리한다.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        category: { type: 'string', enum: [...ESCALATION_CATEGORIES] },
        summary: { type: 'string', description: '문의 내용, 조회한 결과, 유저에게서 받은 정보' },
      },
      required: ['category', 'summary'], additionalProperties: false,
    },
  },
];

export interface ToolCallRecord { name: string; input: unknown; output: unknown; is_error: boolean }

export function runTool(store: Store, sessionUserId: string, name: string, input: Record<string, unknown>): { output: unknown; is_error: boolean } {
  try {
    switch (name) {
      case 'get_account': {
        const a = store.account(sessionUserId);
        return a ? { output: a, is_error: false } : { output: { error: 'ACCOUNT_NOT_FOUND' }, is_error: true };
      }
      case 'get_purchases': {
        const oid = typeof input.order_id === 'string' ? input.order_id : '';
        return { output: store.purchases(sessionUserId, oid || undefined), is_error: false };
      }
      case 'get_mailbox':
        return { output: store.mailbox(sessionUserId), is_error: false };
      case 'create_regrant_ticket': {
        const r = store.createRegrant(sessionUserId, String(input.order_id ?? ''), String(input.reason ?? ''));
        return { output: r, is_error: !r.ok };
      }
      case 'escalate_to_agent': {
        const cat = String(input.category ?? 'other');
        if (!(ESCALATION_CATEGORIES as readonly string[]).includes(cat)) return { output: { error: 'BAD_CATEGORY' }, is_error: true };
        return { output: store.escalate(sessionUserId, cat, String(input.summary ?? '')), is_error: false };
      }
      default:
        return { output: { error: `UNKNOWN_TOOL ${name}` }, is_error: true };
    }
  } catch (e) {
    return { output: { error: 'TOOL_EXCEPTION', message: String((e as Error)?.message ?? e) }, is_error: true };
  }
}
