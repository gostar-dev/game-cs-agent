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
