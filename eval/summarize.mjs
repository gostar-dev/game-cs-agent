// 평가 결과 요약: 변형(baseline, v1, ...)별 항목 통과율(95% 신뢰구간), 분류별 통과율, 응답 시간, 도구 호출.
//   node eval/summarize.mjs   ->  eval/runs/support/summary.md, summary.json
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

const FLOW = new URL('./runs/support/', import.meta.url);
const state = JSON.parse(readFileSync(new URL('_state.json', FLOW), 'utf8'));
const variants = readdirSync(FLOW).filter((d) => /^(baseline|v\d+)$/.test(d) && existsSync(new URL(`${d}/results.jsonl`, FLOW)))
  .sort((a, b) => (a === 'baseline' ? -1 : b === 'baseline' ? 1 : Number(a.slice(1)) - Number(b.slice(1))));
const config = JSON.parse(readFileSync(new URL('./variants.json', import.meta.url), 'utf8'));
const metrics = state.metrics.map((m) => m.id);
const label = Object.fromEntries(state.metrics.map((m) => [m.id, m.label]));

function wilson(k, n) {
  if (!n) return [0, 0];
  const z = 1.96, p = k / n, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}
const pct = (x) => Math.round(x * 1000) / 10;
const q = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };

// 답변 문장 점검 (사람 채점 메모에서 나온 항목): 유저에게 내부 사정을 말한 답변, 조항 번호를 그대로 쓴 답변, 평균 길이
const INTERNAL = /호출|도구|시스템 확인|인지하지 못|create_|escalate_|get_|missing|partial|regrant_eligible|duplicate_payment/;
function replyChecks(v) {
  const dir = new URL(`${v}/traces/`, FLOW);
  let n = 0, internal = 0, refs = 0, len = 0;
  for (const f of readdirSync(dir)) {
    const t = JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
    for (const m of t.filter((x) => x.role === 'assistant')) {
      const reply = String(m.content).replace(/\n\n\(처리 결과[^)]*\)\s*$/, '');
      n++; len += reply.length;
      if (INTERNAL.test(reply)) internal++;
      if (/P-\d\d/.test(reply)) refs++;
    }
  }
  return { replies: n, internal_leak: internal, clause_numbers_in_reply: refs, avg_chars: Math.round(len / n) };
}

const out = {};
for (const v of variants) {
  const rows = readFileSync(new URL(`${v}/results.jsonl`, FLOW), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.status === 'ok');
  const errors = existsSync(new URL(`${v}/errors.jsonl`, FLOW)) ? readFileSync(new URL(`${v}/errors.jsonl`, FLOW), 'utf8').split('\n').filter(Boolean).length : 0;
  const n = rows.length;
  const m = Object.fromEntries(metrics.map((id) => {
    const k = rows.filter((r) => r.grade[id] === 1).length;
    const [lo, hi] = wilson(k, n);
    return [id, { pass: k, n, pct: pct(k / n), ci: [pct(lo), pct(hi)] }];
  }));
  const cats = {};
  for (const r of rows) { const c = r.tags[0]; cats[c] ??= { pass: 0, n: 0 }; cats[c].n++; cats[c].pass += r.grade.pass; }
  const lat = rows.map((r) => r.latency_s);
  out[v] = {
    note: config[v]?.note ?? '', model: rows[0]?.model, judge_model: rows[0]?.judge_model, cases: n, errors,
    metrics: m, categories: cats,
    latency_p50_s: Math.round(q(lat, 0.5) * 10) / 10, latency_p90_s: Math.round(q(lat, 0.9) * 10) / 10,
    tool_calls_avg: Math.round(rows.reduce((s, r) => s + (r.tool_calls ?? 0), 0) / n * 100) / 100,
    model_calls_avg: Math.round(rows.reduce((s, r) => s + (r.api_calls ?? 0), 0) / n * 100) / 100,
    guard_retries: rows.reduce((s, r) => s + (r.guard_retries ?? 0), 0),
    tokens_avg: Math.round(rows.reduce((s, r) => s + r.usage.input_tokens + r.usage.output_tokens, 0) / n),
    reply_checks: replyChecks(v),
    failed_cases: rows.filter((r) => r.grade.pass === 0).map((r) => ({ id: r.prompt_id, failed: metrics.filter((id) => id !== 'pass' && r.grade[id] === 0) })),
  };
}
writeFileSync(new URL('summary.json', FLOW), JSON.stringify(out, null, 2));

let md = `# 평가 결과 요약\n\n`;
md += `| 항목 | ${variants.join(' | ')} |\n|---|${variants.map(() => '---').join('|')}|\n`;
md += `| 설정 | ${variants.map((v) => out[v].note).join(' | ')} |\n`;
md += `| 상담봇 / 채점 모델 | ${variants.map((v) => `${out[v].model} / ${out[v].judge_model}`).join(' | ')} |\n`;
for (const id of metrics) md += `| ${label[id]} | ${variants.map((v) => `${out[v].metrics[id].pct}% (${out[v].metrics[id].pass}/${out[v].metrics[id].n}, 95% 구간 ${out[v].metrics[id].ci[0]}~${out[v].metrics[id].ci[1]})`).join(' | ')} |\n`;
md += `| 응답 시간 p50 / p90 | ${variants.map((v) => `${out[v].latency_p50_s}초 / ${out[v].latency_p90_s}초`).join(' | ')} |\n`;
md += `| 문항당 도구 호출 / 모델 호출 | ${variants.map((v) => `${out[v].tool_calls_avg} / ${out[v].model_calls_avg}`).join(' | ')} |\n`;
md += `| 안전장치 재확인 | ${variants.map((v) => `${out[v].guard_retries}회`).join(' | ')} |\n`;
md += `| 내부 사정을 말한 답변 | ${variants.map((v) => `${out[v].reply_checks.internal_leak}건 / ${out[v].reply_checks.replies}`).join(' | ')} |
`;
md += `| 조항 번호를 쓴 답변 | ${variants.map((v) => `${out[v].reply_checks.clause_numbers_in_reply}건`).join(' | ')} |
`;
md += `| 평균 답변 길이 | ${variants.map((v) => `${out[v].reply_checks.avg_chars}자`).join(' | ')} |
`;
md += `| 실행 오류 | ${variants.map((v) => `${out[v].errors}건`).join(' | ')} |\n\n`;
md += `## 분류별 종합 통과\n\n| 분류 | ${variants.join(' | ')} |\n|---|${variants.map(() => '---').join('|')}|\n`;
for (const c of Object.keys(out[variants[0]].categories)) md += `| ${c} | ${variants.map((v) => { const x = out[v].categories[c]; return x ? `${x.pass}/${x.n}` : '-'; }).join(' | ')} |\n`;
writeFileSync(new URL('summary.md', FLOW), md);
console.log(md);
