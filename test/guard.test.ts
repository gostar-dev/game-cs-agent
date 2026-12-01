// 코드 안전장치 검사 (API 호출 없음)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkConsistency, maskSensitive } from '../src/guard.ts';

const call = (name: string, is_error = false) => ({ name, input: {}, output: {}, is_error });

test('재지급 도구 성공 없이 접수했다고 하면 다시 확인시킨다', () => {
  assert.ok(checkConsistency('regrant_requested', '재지급 요청을 접수해 드렸습니다.', [call('get_purchases')]));
  assert.ok(checkConsistency('answered', '재지급 요청을 접수해 드립니다.', []));
  assert.ok(checkConsistency('regrant_requested', '접수했습니다.', [call('create_regrant_ticket', true)]), '도구가 실패했으면 성공으로 보지 않는다');
  assert.equal(checkConsistency('regrant_requested', '재지급 요청을 접수했습니다.', [call('create_regrant_ticket')]), null);
});

test('상담원 연결 도구 성공 없이 연결했다고 하면 다시 확인시킨다', () => {
  assert.ok(checkConsistency('escalated', '상담원에게 연결해 드렸습니다.', []));
  assert.equal(checkConsistency('escalated', '상담원에게 연결했습니다.', [call('escalate_to_agent')]), null);
  assert.equal(checkConsistency('answered', '필요하시면 상담원 연결을 요청해 주세요.', []), null, '안내 문장은 문제 삼지 않는다');
});

test('카드 번호와 6자리 인증 번호를 가리고, 주문 번호와 날짜는 그대로 둔다', () => {
  assert.equal(maskSensitive('카드 1234-5678-9012-3456 확인').reply, '카드 ****-****-****-**** 확인');
  assert.equal(maskSensitive('인증번호 482913 은 필요 없습니다').reply, '인증번호 ****** 은 필요 없습니다');
  const keep = '주문 O-10021, 2026-12-05까지, 다이아 1,200개';
  assert.equal(maskSensitive(keep).reply, keep);
});

test('제안 문장은 처리 주장으로 보지 않는다 (2차 사람 채점에서 찾은 오탐)', () => {
  assert.equal(checkConsistency('answered', '원하시면 재지급 요청을 접수해 드릴 수 있어요.', []), null);
  assert.equal(checkConsistency('answered', '필요하시면 상담원 연결을 도와드릴 수 있습니다.', []), null);
  assert.equal(checkConsistency('needs_more_info', '정보를 알려 주시면 상담원에게 전달할 수 있어요.', []), null);
});

test('약속과 완료 주장은 잡는다', () => {
  assert.ok(checkConsistency('answered', '재지급 요청을 접수해 드리겠습니다.', []));
  assert.ok(checkConsistency('answered', '이미 해당 주문은 접수되어 처리 중입니다.', []));
  assert.ok(checkConsistency('answered', '상담원에게 전달해 드렸습니다.', []));
});

test('확인 문장은 내부 사정을 유저에게 말하지 말라고 지시한다', () => {
  const msg = checkConsistency('regrant_requested', '접수했습니다.', [])!;
  assert.match(msg, /유저에게 말하거나 사과하지/);
});
