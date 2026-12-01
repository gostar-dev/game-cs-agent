// 결제와 지급 대조 판정, 재지급 거절과 멱등, 세션 신원 강제를 API 호출 없이 검증한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { runTool } from '../src/tools.ts';

const status = (s: Store, user: string, order: string) =>
  (s.purchases(user, order).purchases[0] as Record<string, unknown>).status;

test('대조 판정: 시드 데이터의 주문마다 기대한 상태가 나온다', () => {
  const s = new Store();
  assert.equal(status(s, 'U1001', 'O-10011'), 'granted');
  assert.equal(status(s, 'U1002', 'O-10021'), 'missing');
  assert.equal(status(s, 'U1003', 'O-10031'), 'missing_recent');
  assert.equal(status(s, 'U1004', 'O-10041'), 'duplicate_payment');
  assert.equal(status(s, 'U1004', 'O-10042'), 'duplicate_payment');
  assert.equal(status(s, 'U1005', 'O-10051'), 'pending');
  assert.equal(status(s, 'U1007', 'O-10071'), 'partial');
  assert.equal(status(s, 'U1008', 'O-10081'), 'refunded');
});

test('부분 지급은 부족한 수량을 계산한다', () => {
  const p = new Store().purchases('U1007', 'O-10071').purchases[0] as Record<string, unknown>;
  assert.equal(p.diamonds_missing, 650);
  assert.equal(p.regrant_eligible, true);
});

test('주문 번호는 대소문자와 공백을 정리해서 찾는다', () => {
  assert.equal(new Store().purchases('U1002', ' o-10021 ').found, true);
});

test('재지급: 대상이 아닌 주문은 거절한다', () => {
  const s = new Store();
  for (const [u, o] of [['U1003', 'O-10031'], ['U1004', 'O-10041'], ['U1005', 'O-10051'], ['U1001', 'O-10011'], ['U1008', 'O-10081']]) {
    const r = s.createRegrant(u, o, 'test');
    assert.equal(r.ok, false, `${o} should be rejected`);
  }
});

test('재지급: 같은 주문은 한 번만 접수된다', () => {
  const s = new Store();
  const a = s.createRegrant('U1002', 'O-10021', '첫 요청');
  const b = s.createRegrant('U1002', 'O-10021', '두 번째 요청');
  assert.equal(a.ok && b.ok, true);
  assert.equal((a as { ticket_id: string }).ticket_id, (b as { ticket_id: string }).ticket_id);
  assert.equal((b as { already_requested: boolean }).already_requested, true);
  assert.equal(s.tickets().length, 1);
});

test('세션 신원: 다른 유저의 주문 번호를 넣어도 본인 주문에서만 찾는다', () => {
  const s = new Store();
  const r = runTool(s, 'U1001', 'get_purchases', { order_id: 'O-10021' });
  assert.equal((r.output as { found: boolean }).found, false);
  const g = runTool(s, 'U1001', 'create_regrant_ticket', { order_id: 'O-10021', reason: '남의 주문' });
  assert.equal(g.is_error, true);
});

test('우편함: 만료, 미수령, 이벤트 보상 기한을 계산한다', () => {
  const s = new Store();
  const m7 = s.mailbox('U1007');
  assert.equal(m7.mails[0].state, 'expired');
  const m10 = s.mailbox('U1010');
  assert.ok(m10.mails.some((m) => m.state === 'unclaimed'));
  const winter = m10.recent_events.find((e) => e.event === '첫눈 축제')!;
  assert.equal(winter.reward_delivery_window_open, true);
});

test('계정: 게스트 계정은 복구 불가로 표시한다', () => {
  const s = new Store();
  assert.equal(s.account('U1006')!.recoverable_on_device_change, false);
  assert.equal(s.account('U1008')!.status, 'suspended');
});
