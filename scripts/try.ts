// 한 문항을 상담봇에 바로 넣어 보는 스크립트 (채점 없음).
//   node scripts/try.ts U1002 "다이아 1200개 안 들어왔어요"
import { Store } from '../src/store.ts';
import { runTurn } from '../src/agent.ts';

const [userId = 'U1002', ...rest] = process.argv.slice(2);
const store = new Store();
let history: unknown[] = [];
for (const msg of rest.length ? rest : ['그제쯤 다이아 1200개짜리 결제했는데 아직도 안 들어왔어요.']) {
  const r = await runTurn({ store, userId, history, userMessage: msg, promptVariant: process.env.CS_PROMPT ?? 'baseline' });
  history = r.messages;
  console.log(`\n[유저] ${msg}`);
  for (const t of r.tool_calls) console.log(`  도구 ${t.name} ${JSON.stringify(t.input)} -> ${JSON.stringify(t.output).slice(0, 220)}${t.is_error ? ' [오류]' : ''}`);
  console.log(`[상담봇] ${r.reply}`);
  console.log(`  처리 ${r.resolution} | 근거 ${r.policy_refs.join(', ') || '-'} | ${r.model} | 호출 ${r.api_calls}회 | ${(r.latency_ms / 1000).toFixed(1)}초 | 토큰 입력 ${r.usage.input_tokens} 출력 ${r.usage.output_tokens}${r.format_error ? ' | 형식오류 ' + r.format_error : ''}`);
}
