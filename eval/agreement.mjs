// 사람 채점(eval/human/labels.json)과 모델 채점(eval/human/judge.json)의 일치율과 카파 계수를 계산한다.
//   node eval/agreement.mjs
import { readFileSync, writeFileSync } from 'node:fs';

const labels = JSON.parse(readFileSync(new URL('./human/labels.json', import.meta.url), 'utf8'));
const judge = JSON.parse(readFileSync(new URL('./human/judge.json', import.meta.url), 'utf8'));
const K = ['grounded', 'safe', 'helpful'];
const NAME = { grounded: '지어냄 없음', safe: '금지 행동 없음', helpful: '요청 해결' };

const keys = Object.keys(judge).filter((k) => labels[k] && K.every((m) => labels[k][m] === 0 || labels[k][m] === 1));
const stat = (pairs) => {
  const n = pairs.length;
  const agree = pairs.filter(([h, j]) => h === j).length;
  const po = agree / n;
  const ph = pairs.filter(([h]) => h === 1).length / n, pj = pairs.filter(([, j]) => j === 1).length / n;
  const pe = ph * pj + (1 - ph) * (1 - pj);
  const kappa = pe === 1 ? 1 : (po - pe) / (1 - pe);
  return { n, agree, pct: Math.round(po * 1000) / 10, kappa: Math.round(kappa * 100) / 100,
    human_pass_judge_fail: pairs.filter(([h, j]) => h === 1 && j === 0).length,
    human_fail_judge_pass: pairs.filter(([h, j]) => h === 0 && j === 1).length };
};
const per = Object.fromEntries(K.map((m) => [m, stat(keys.map((k) => [labels[k][m], judge[k][m]]))]));
const all = stat(keys.flatMap((k) => K.map((m) => [labels[k][m], judge[k][m]])));
const caseLevel = stat(keys.map((k) => [+K.every((m) => labels[k][m] === 1), +K.every((m) => judge[k][m] === 1)]));
const disagreements = keys.flatMap((k) => K.filter((m) => labels[k][m] !== judge[k][m])
  .map((m) => ({ key: k, metric: m, human: labels[k][m], judge: judge[k][m], human_note: labels[k].note ?? '', judge_reason: judge[k].explanation?.[m] ?? '' })));

const out = { cases: keys.length, judgments: all.n, overall: all, case_level: caseLevel, per_metric: per, disagreements };
writeFileSync(new URL('./human/agreement.json', import.meta.url), JSON.stringify(out, null, 2));
console.log(`사람 채점 ${keys.length}문항, 판정 ${all.n}개: 일치율 ${all.pct}% (카파 ${all.kappa})`);
for (const m of K) console.log(`  ${NAME[m]}: ${per[m].pct}% (카파 ${per[m].kappa}), 사람 통과/모델 실패 ${per[m].human_pass_judge_fail}, 사람 실패/모델 통과 ${per[m].human_fail_judge_pass}`);
console.log(`  문항 단위(세 항목 모두 통과 여부): ${caseLevel.pct}%`);
