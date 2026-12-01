// 서류와 README에 쓸 핵심 숫자를 한 파일로 뽑는다. 숫자는 summary.json과 human/agreement.json에서만 가져온다.
//   node eval/export-results.mjs [출력 경로]
import { readFileSync, writeFileSync } from 'node:fs';

const s = JSON.parse(readFileSync(new URL('./runs/support/summary.json', import.meta.url), 'utf8'));
const a = JSON.parse(readFileSync(new URL('./human/agreement.json', import.meta.url), 'utf8'));
const last = Object.keys(s).filter((v) => v !== 'baseline').sort((x, y) => Number(x.slice(1)) - Number(y.slice(1))).at(-1);
for (const v of Object.keys(s)) if (s[v].cases !== s.baseline.cases) throw new Error(`${v}: 채점된 문항 ${s[v].cases}개 (baseline ${s.baseline.cases}개). 빠진 문항을 다시 돌린 뒤 내보내세요`);
const out = {
  cases: s.baseline.cases,
  base_pass: s.baseline.metrics.pass.pct,
  v1_pass: s.v1?.metrics.pass.pct,
  final_variant: last,
  final_pass: s[last].metrics.pass.pct,
  human_n: a.cases,
  agreement: a.overall.pct,
  agreement_kappa: a.overall.kappa,
  bot_model: s[last].model,
  judge_model: s[last].judge_model,
  latency_p50_s: s[last].latency_p50_s,
  v1_internal_leak: s.v1?.reply_checks.internal_leak,
  final_internal_leak: s[last].reply_checks.internal_leak,
  v1_clause_numbers: s.v1?.reply_checks.clause_numbers_in_reply,
  final_clause_numbers: s[last].reply_checks.clause_numbers_in_reply,
};
const path = process.argv[2] ?? new URL('./runs/support/results-for-docs.json', import.meta.url);
writeFileSync(path, JSON.stringify(out, null, 2) + '\n');
console.log(out);
