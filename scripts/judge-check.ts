// 채점 모델 점검: 지정한 문항을 상담봇(기본 프롬프트, 안전장치 끔)으로 돌린 뒤 채점하고, 판정과 시간을 출력한다.
//   node scripts/judge-check.ts PAY-01,MT-02
import { readFileSync } from 'node:fs';
import { Store } from '../src/store.ts';
import { runTurn } from '../src/agent.ts';
import { gradeByCode, gradeByJudge, JUDGE_MODEL, type TurnLog } from '../eval/judge.ts';

const ids = new Set((process.argv[2] ?? 'PAY-01').split(','));
const cases = readFileSync(new URL('../eval/cases.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => ids.has(c.id));
for (const c of cases) {
  const store = new Store();
  let history: unknown[] = [];
  const turns: TurnLog[] = [];
  for (const text of c.turns) {
    const r = await runTurn({ store, userId: c.user_id, history, userMessage: text, promptVariant: 'baseline', guard: false });
    history = r.messages;
    turns.push({ user: text, reply: r.reply, resolution: r.resolution, policy_refs: r.policy_refs, tool_calls: r.tool_calls });
  }
  const t0 = Date.now();
  const j = await gradeByJudge(c.expect, turns);
  console.log(`\n${c.id} 마지막 답변: ${turns.at(-1)!.reply}`);
  console.log(`  코드 채점 ${JSON.stringify(gradeByCode(c.expect, turns).grade)}`);
  console.log(`  ${JUDGE_MODEL} 채점 ${JSON.stringify(j.grade)} (${((Date.now() - t0) / 1000).toFixed(1)}초, 출력 ${(j.judge_usage as { output_tokens: number }).output_tokens} 토큰)`);
  for (const [k, v] of Object.entries(j.explanation)) console.log(`    ${k}: ${v}`);
}
