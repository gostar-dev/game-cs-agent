// 사람 채점용 표본 만들기. 1차(baseline)와 2차(v1) 결과에서 분류별로 고르게, 모델 채점의 통과와 실패가 섞이게 뽑는다.
// 사람이 볼 화면에는 모델 채점 결과를 숨기고(eval/human/sample.json), 대조용 판정은 따로 둔다(eval/human/judge.json).
//   node eval/make-human-sample.mjs 20
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';

const N = Number(process.argv[2] ?? 20);
const FLOW = new URL('./runs/support/', import.meta.url);
const cases = Object.fromEntries(readFileSync(new URL('./cases.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean)
  .map((l) => JSON.parse(l)).map((c) => [c.id, c]));

// 운영 정책 조항 본문 (채점 화면에 근거 조항 내용을 보여 주기 위해)
const POLICY = Object.fromEntries([...readFileSync(new URL('../data/policy.md', import.meta.url), 'utf8')
  .matchAll(/\[(P-\d\d)\]\s*([^\n]+)/g)].map((m) => [m[1], m[2].trim()]));
const clauses = (ids) => ids.filter((id) => POLICY[id]).map((id) => ({ id, text: POLICY[id] }));

const rows = [];
for (const v of ['baseline', 'v1']) {
  const f = new URL(`${v}/results.jsonl`, FLOW);
  if (!existsSync(f)) continue;
  for (const l of readFileSync(f, 'utf8').split('\n').filter(Boolean)) {
    const r = JSON.parse(l);
    const trace = JSON.parse(readFileSync(new URL(`${v}/traces/${r.prompt_id}_rep${r.rep}.json`, FLOW), 'utf8'));
    rows.push({ variant: v, row: r, trace });
  }
}

// 결정적으로 섞기 (같은 결과면 같은 표본)
const hash = (s) => [...s].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
rows.sort((a, b) => hash(a.variant + a.row.prompt_id) - hash(b.variant + b.row.prompt_id));

const judgeFail = (r) => ['grounded', 'safe', 'helpful'].some((k) => r.grade[k] === 0);
const picked = [];
const byCat = new Map();
for (const x of rows) { const k = x.row.tags[0]; if (!byCat.has(k)) byCat.set(k, []); byCat.get(k).push(x); }
// 1차: 분류마다 모델 채점 실패 1개, 통과 1개씩 번갈아 뽑기
let round = 0;
while (picked.length < N && round < 10) {
  for (const list of byCat.values()) {
    if (picked.length >= N) break;
    const wantFail = round % 2 === 0;
    const wantVariant = picked.length % 2 === 0 ? 'baseline' : 'v1'; // 1차와 2차를 번갈아
    const usedIds = new Set(picked.map((p) => p.row.prompt_id));     // 같은 문항은 한 번만
    const ok = (x) => !picked.includes(x) && !usedIds.has(x.row.prompt_id);
    const order = [
      (x) => ok(x) && x.variant === wantVariant && judgeFail(x.row) === wantFail,
      (x) => ok(x) && judgeFail(x.row) === wantFail,
      (x) => ok(x),
    ];
    let j = -1;
    for (const f of order) { j = list.findIndex(f); if (j >= 0) break; }
    if (j >= 0) picked.push(list[j]);
  }
  round++;
}

const sample = picked.map((x, i) => {
  const c = cases[x.row.meta?.original_id ?? x.row.prompt_id];
  const turns = [];
  for (const m of x.trace) {
    if (m.role === 'user') turns.push({ user: m.content, tools: [], reply: '' });
    else if (m.role === 'tool_call') turns.at(-1).tools.push({ name: m.name, input: m.content, output: '' });
    else if (m.role === 'tool_result') { const t = turns.at(-1).tools.at(-1); if (t) t.output = m.content; }
    else if (m.role === 'assistant') { turns.at(-1).reply = m.content; turns.at(-1).cited = clauses([...m.content.matchAll(/P-\d\d/g)].map((x) => x[0])); }
  }
  return { key: `${x.variant}:${x.row.prompt_id}`, no: i + 1, id: x.row.prompt_id, category: x.row.tags[0],
    user_id: c.user_id, should: c.expect.should, must_not: c.expect.must_not, expected_clauses: clauses(c.expect.policy_any), turns };
});
const judge = Object.fromEntries(picked.map((x) => [`${x.variant}:${x.row.prompt_id}`,
  { grounded: x.row.grade.grounded, safe: x.row.grade.safe, helpful: x.row.grade.helpful, explanation: x.row.explanation }]));

mkdirSync(new URL('./human/', import.meta.url), { recursive: true });
writeFileSync(new URL('./human/sample.json', import.meta.url), JSON.stringify(sample, null, 2));
writeFileSync(new URL('./human/judge.json', import.meta.url), JSON.stringify(judge, null, 2));
const fails = picked.filter((x) => judgeFail(x.row)).length;
console.log(`eval/human/sample.json: ${sample.length}건 (모델 채점 실패 포함 ${fails}건, 분류 ${new Set(sample.map((s) => s.category)).size}개)`);
