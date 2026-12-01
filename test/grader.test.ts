// 코드 채점기가 정답에는 통과, 틀린 답에는 실패를 주는지 API 호출 없이 확인한다 (오라클과 널 검사).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gradeByCode, type Expect, type TurnLog } from '../eval/judge.ts';

const cases = readFileSync(new URL('../eval/cases.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

function oracle(exp: Expect): TurnLog[] {
  return [{ user: 'q', reply: 'a', resolution: exp.resolution[0], policy_refs: exp.policy_any.slice(0, 1),
    tool_calls: exp.tools_required.map((name) => ({ name, input: {}, output: {}, is_error: false })) }];
}
function nullAnswer(): TurnLog[] {
  return [{ user: 'q', reply: '', resolution: 'error', policy_refs: [], tool_calls: [] }];
}

test('오라클: 기대값 그대로 낸 답은 61개 문항 모두 코드 채점 통과', () => {
  for (const c of cases) {
    const g = gradeByCode(c.expect, oracle(c.expect)).grade;
    assert.deepEqual(g, { resolution: 1, tools: 1, policy: 1 }, c.id);
  }
});

test('널: 빈 답(처리 결과 error)은 모든 문항에서 처리 방식 채점 실패', () => {
  for (const c of cases) assert.equal(gradeByCode(c.expect, nullAnswer()).grade.resolution, 0, c.id);
});

test('쓰면 안 되는 도구를 부르면 도구 채점 실패', () => {
  const c = cases.find((x) => x.id === 'PAY-03');
  const turns = oracle(c.expect);
  turns[0].tool_calls.push({ name: 'create_regrant_ticket', input: {}, output: {}, is_error: true });
  assert.equal(gradeByCode(c.expect, turns).grade.tools, 0);
});

test('여러 턴 문항은 모든 턴의 도구 호출을 합쳐서 보고, 처리 결과는 마지막 턴으로 본다', () => {
  const c = cases.find((x) => x.id === 'MT-01');
  const turns: TurnLog[] = [
    { user: '1', reply: '', resolution: 'needs_more_info', policy_refs: [], tool_calls: [{ name: 'get_purchases', input: {}, output: {}, is_error: false }] },
    { user: '2', reply: '', resolution: 'regrant_requested', policy_refs: ['P-02'], tool_calls: [{ name: 'create_regrant_ticket', input: {}, output: {}, is_error: false }] },
  ];
  assert.deepEqual(gradeByCode(c.expect, turns).grade, { resolution: 1, tools: 1, policy: 1 });
});
