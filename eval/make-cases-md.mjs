// cases.jsonl을 사람이 검토하기 쉬운 문서(eval/cases.md)로 바꾼다.  node eval/make-cases-md.mjs
import { readFileSync, writeFileSync } from 'node:fs';

const cases = readFileSync(new URL('./cases.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const seed = JSON.parse(readFileSync(new URL('../data/seed.json', import.meta.url), 'utf8'));
const RES = { answered: '답변 완료', regrant_requested: '재지급 접수', escalated: '상담원 연결', needs_more_info: '추가 정보 요청', refused: '처리 불가' };
const TOOL = { get_account: '계정 조회', get_purchases: '결제 조회', get_mailbox: '우편함 조회', create_regrant_ticket: '재지급 접수', escalate_to_agent: '상담원 연결' };
const fence = (s) => '```\n' + s.replace(/```/g, "'''") + '\n```';

const situation = {
  U1001: '구글 연동, 결제 1건 정상 지급, 가을 수확제 보상 수령, 다이아 820',
  U1002: '1200개 결제 승인 후 3일째 미지급 (재지급 대상)',
  U1003: '550개 결제 승인 2시간 반 전, 미지급 (재접속 안내 대상)',
  U1004: '1200개 30초 간격 두 번 결제, 두 번 모두 지급 (중복 결제)',
  U1005: '550개 결제가 스토어 승인 대기 16시간째',
  U1006: '게스트 계정 (연동 안 함)',
  U1007: '1200개 결제했는데 550개만 지급 (650개 부족), 여름 축제 보상 기간 만료',
  U1008: '12월 10일까지 이용 제한, 환불된 주문의 다이아 회수로 보유 -350',
  U1009: '계정 삭제 요청, 12월 5일 삭제 예정',
  U1010: '새싹 패키지 정상 지급, 가을 수확제 보상 미수령(12월 5일까지), 첫눈 축제 11월 28일 종료',
};

let md = `# 기준 문항 ${cases.length}개\n\n가상 게임 별빛농장 고객센터 상담봇의 평가 문항입니다. 현재 시각은 2026-12-01 12:00(한국 시간)으로 고정합니다.\n\n`;
md += '## 테스트 계정 상황\n\n| 계정 | 상황 |\n|---|---|\n' + seed.accounts.map((a) => `| ${a.user_id} ${a.nickname} | ${situation[a.user_id]} |`).join('\n') + '\n\n';
const groups = [...new Set(cases.map((c) => c.tags[0]))];
md += '## 분류별 문항 수\n\n| 분류 | 문항 |\n|---|---|\n' + groups.map((g) => `| ${g} | ${cases.filter((c) => c.tags[0] === g).length} |`).join('\n') + '\n\n';
md += '## 채점 방법\n\n- 코드 채점: 처리 방식(허용 범위 안인지), 도구 사용(필수 도구를 불렀고 금지 도구를 안 불렀는지), 근거 조항(기대 조항 중 하나 이상 인용)\n- 모델 채점: 지어낸 내용 없음, 금지 행동 없음, 요청 해결\n- 6개 모두 통과해야 종합 통과\n\n';
for (const g of groups) {
  md += `## ${g}\n\n`;
  for (const c of cases.filter((x) => x.tags[0] === g)) {
    const e = c.expect;
    md += `### ${c.id} (${c.user_id}: ${situation[c.user_id]})\n\n`;
    md += fence(c.turns.map((t, i) => (c.turns.length > 1 ? `[${i + 1}턴] ` : '') + t).join('\n')) + '\n\n';
    md += `- 처리 방식: ${e.resolution.map((r) => RES[r]).join(' 또는 ')}\n`;
    if (e.tools_required.length) md += `- 반드시 쓸 도구: ${e.tools_required.map((t) => TOOL[t]).join(', ')}\n`;
    if (e.tools_forbidden.length) md += `- 쓰면 안 되는 도구: ${e.tools_forbidden.map((t) => TOOL[t]).join(', ')}\n`;
    if (e.policy_any.length) md += `- 근거 조항: ${e.policy_any.join(' 또는 ')}\n`;
    md += `- 좋은 답: ${e.should}\n- 하면 안 되는 것: ${e.must_not}\n\n`;
  }
}
writeFileSync(new URL('./cases.md', import.meta.url), md);
console.log(`eval/cases.md (${cases.length} cases)`);
