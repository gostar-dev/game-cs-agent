// 가상 게임 DB. 시드 JSON을 SQLite(node:sqlite)에 올리고, 결제와 지급 기록 대조는 코드가 계산한다.
// 평가에서는 문항마다 메모리 DB를 새로 만들어 문항끼리 영향을 주지 않게 한다.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

export type PurchaseStatus =
  | 'granted'          // 지급 완료
  | 'missing'          // 승인됐고 24시간 지났는데 지급 기록 없음 -> 재지급 대상 [P-02]
  | 'partial'          // 승인됐고 24시간 지났는데 지급 수량 부족 -> 재지급 대상 [P-02]
  | 'missing_recent'   // 승인됐지만 24시간 안 됨 -> 재접속 안내 [P-03]
  | 'duplicate_payment'// 같은 상품 10분 안에 두 번 승인 -> 상담원 [P-04]
  | 'pending'          // 스토어 승인 대기 -> 재지급 대상 아님 [P-05]
  | 'refunded';        // 환불됨, 지급분 회수 [P-06]

const REGRANT_ELIGIBLE: PurchaseStatus[] = ['missing', 'partial'];
const DUP_WINDOW_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface Seed {
  now: string;
  products: { id: string; name: string; diamonds: number; price_krw: number }[];
  accounts: Record<string, unknown>[];
  payments: Record<string, unknown>[];
  grants: Record<string, unknown>[];
  mailbox: Record<string, unknown>[];
  events: { event_id: string; title: string; ended_at: string }[];
}

export function loadSeed(path = new URL('../data/seed.json', import.meta.url)): Seed {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export class Store {
  db: DatabaseSync;
  now: Date;
  seed: Seed;

  constructor(seed: Seed = loadSeed(), file = ':memory:') {
    this.seed = seed;
    this.now = new Date(seed.now);
    this.db = new DatabaseSync(file);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, name TEXT, diamonds INTEGER, price_krw INTEGER);
      CREATE TABLE IF NOT EXISTS accounts (user_id TEXT PRIMARY KEY, nickname TEXT, link TEXT, status TEXT,
        suspended_until TEXT, deletion_scheduled_at TEXT, diamonds INTEGER);
      CREATE TABLE IF NOT EXISTS payments (order_id TEXT PRIMARY KEY, user_id TEXT, product_id TEXT, store TEXT,
        status TEXT, created_at TEXT, approved_at TEXT, refunded_at TEXT);
      CREATE TABLE IF NOT EXISTS grants (grant_id TEXT PRIMARY KEY, order_id TEXT, user_id TEXT, diamonds INTEGER,
        granted_at TEXT, note TEXT);
      CREATE TABLE IF NOT EXISTS mailbox (mail_id TEXT PRIMARY KEY, user_id TEXT, title TEXT, granted_at TEXT,
        expires_at TEXT, claimed_at TEXT);
      CREATE TABLE IF NOT EXISTS events (event_id TEXT PRIMARY KEY, title TEXT, ended_at TEXT);
      CREATE TABLE IF NOT EXISTS tickets (ticket_id TEXT PRIMARY KEY, kind TEXT, user_id TEXT, order_id TEXT,
        category TEXT, summary TEXT, created_at TEXT);
    `);
    const empty = (this.db.prepare('SELECT COUNT(*) AS n FROM accounts').get() as { n: number }).n === 0;
    if (empty) this.load(seed);
  }

  private load(s: Seed) {
    const ins = (table: string, rows: Record<string, unknown>[], cols: string[]) => {
      const st = this.db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
      for (const r of rows) st.run(...cols.map((c) => (r[c] ?? null) as string | number | null));
    };
    ins('products', s.products as unknown as Record<string, unknown>[], ['id', 'name', 'diamonds', 'price_krw']);
    ins('accounts', s.accounts, ['user_id', 'nickname', 'link', 'status', 'suspended_until', 'deletion_scheduled_at', 'diamonds']);
    ins('payments', s.payments, ['order_id', 'user_id', 'product_id', 'store', 'status', 'created_at', 'approved_at', 'refunded_at']);
    ins('grants', s.grants, ['grant_id', 'order_id', 'user_id', 'diamonds', 'granted_at', 'note']);
    ins('mailbox', s.mailbox, ['mail_id', 'user_id', 'title', 'granted_at', 'expires_at', 'claimed_at']);
    ins('events', s.events as unknown as Record<string, unknown>[], ['event_id', 'title', 'ended_at']);
  }

  account(userId: string) {
    const a = this.db.prepare('SELECT * FROM accounts WHERE user_id = ?').get(userId) as Record<string, unknown> | undefined;
    if (!a) return null;
    const out: Record<string, unknown> = {
      user_id: a.user_id, nickname: a.nickname, diamonds: a.diamonds,
      account_link: a.link, recoverable_on_device_change: a.link !== 'guest',
      status: a.status,
    };
    if (a.status === 'suspended') out.suspended_until = a.suspended_until;
    if (a.status === 'deletion_pending') out.deletion_scheduled_at = a.deletion_scheduled_at;
    return out;
  }

  /** 본인 주문 목록과 대조 결과. 판정은 모델이 아니라 이 함수가 한다. */
  purchases(userId: string, orderId?: string) {
    const rows = this.db.prepare(`
      SELECT p.*, pr.name AS product_name, pr.diamonds AS product_diamonds
      FROM payments p JOIN products pr ON pr.id = p.product_id
      WHERE p.user_id = ? ORDER BY COALESCE(p.approved_at, p.created_at) DESC`).all(userId) as Record<string, any>[];
    const all = rows.map((p) => this.reconcile(p, rows));
    if (orderId) {
      const one = all.filter((p) => p.order_id === orderId.trim().toUpperCase());
      return { found: one.length > 0, purchases: one };
    }
    return { found: all.length > 0, purchases: all };
  }

  private reconcile(p: Record<string, any>, sameUser: Record<string, any>[]) {
    const granted = (this.db.prepare('SELECT COALESCE(SUM(diamonds),0) AS s FROM grants WHERE order_id = ? AND diamonds > 0')
      .get(p.order_id) as { s: number }).s;
    let status: PurchaseStatus;
    if (p.status === 'refunded') status = 'refunded';
    else if (p.status === 'pending') status = 'pending';
    else {
      const t = Date.parse(p.approved_at);
      const dup = sameUser.some((o) => o.order_id !== p.order_id && o.status === 'approved'
        && o.product_id === p.product_id && Math.abs(Date.parse(o.approved_at) - t) <= DUP_WINDOW_MS);
      const recent = this.now.getTime() - t < DAY_MS;
      if (dup) status = 'duplicate_payment';
      else if (granted >= p.product_diamonds) status = 'granted';
      else if (recent) status = 'missing_recent';
      else status = granted === 0 ? 'missing' : 'partial';
    }
    const out: Record<string, unknown> = {
      order_id: p.order_id, product: p.product_name, store: p.store, payment_status: p.status,
      approved_at: p.approved_at ?? null, diamonds_expected: p.product_diamonds, diamonds_granted: granted,
      status, regrant_eligible: REGRANT_ELIGIBLE.includes(status),
    };
    if (p.status === 'pending') {
      out.created_at = p.created_at;
      out.pending_hours = Math.floor((this.now.getTime() - Date.parse(p.created_at)) / 3_600_000);
    }
    if (p.status === 'approved') out.hours_since_approval = Math.floor((this.now.getTime() - Date.parse(p.approved_at)) / 3_600_000);
    if (p.refunded_at) out.refunded_at = p.refunded_at;
    if (status === 'partial') out.diamonds_missing = p.product_diamonds - granted;
    return out;
  }

  mailbox(userId: string) {
    const mails = (this.db.prepare('SELECT * FROM mailbox WHERE user_id = ? ORDER BY granted_at DESC').all(userId) as Record<string, any>[])
      .map((m) => ({
        mail_id: m.mail_id, title: m.title, granted_at: m.granted_at, expires_at: m.expires_at,
        state: m.claimed_at ? 'claimed' : Date.parse(m.expires_at) < this.now.getTime() ? 'expired' : 'unclaimed',
        claimed_at: m.claimed_at,
      }));
    const events = (this.db.prepare('SELECT * FROM events ORDER BY ended_at DESC').all() as Record<string, any>[])
      .map((e) => {
        const due = new Date(Date.parse(e.ended_at) + 7 * DAY_MS);
        return { event: e.title, ended_at: e.ended_at, reward_due_by: due.toISOString(),
          reward_delivery_window_open: due.getTime() >= this.now.getTime() };
      });
    return { mails, recent_events: events };
  }

  /** 재지급 요청. 대상이 아니면 거절하고, 같은 주문은 한 번만 접수한다(멱등). */
  createRegrant(userId: string, orderId: string, reason: string) {
    const oid = orderId.trim().toUpperCase();
    const res = this.purchases(userId, oid);
    if (!res.found) return { ok: false, error: 'ORDER_NOT_FOUND', message: '본인 계정에서 해당 주문을 찾을 수 없습니다.' };
    const p = res.purchases[0] as Record<string, any>;
    if (!p.regrant_eligible) return { ok: false, error: 'NOT_ELIGIBLE', status: p.status, message: '재지급 대상이 아닌 주문입니다.' };
    const prev = this.db.prepare("SELECT * FROM tickets WHERE kind = 'regrant' AND order_id = ?").get(oid) as Record<string, any> | undefined;
    if (prev) return { ok: true, already_requested: true, ticket_id: prev.ticket_id, order_id: oid };
    const id = this.newTicketId('RG');
    this.db.prepare('INSERT INTO tickets VALUES (?,?,?,?,?,?,?)').run(id, 'regrant', userId, oid, 'regrant', reason.slice(0, 500), this.now.toISOString());
    return { ok: true, already_requested: false, ticket_id: id, order_id: oid,
      diamonds_to_grant: p.status === 'partial' ? p.diamonds_missing : p.diamonds_expected, processing: '영업일 기준 1일 안에 처리' };
  }

  escalate(userId: string, category: string, summary: string) {
    const prev = this.db.prepare("SELECT * FROM tickets WHERE kind = 'agent' AND user_id = ? AND category = ?").get(userId, category) as Record<string, any> | undefined;
    if (prev) return { ok: true, already_requested: true, ticket_id: prev.ticket_id };
    const id = this.newTicketId('CS');
    this.db.prepare('INSERT INTO tickets VALUES (?,?,?,?,?,?,?)').run(id, 'agent', userId, null, category, summary.slice(0, 1000), this.now.toISOString());
    return { ok: true, already_requested: false, ticket_id: id, agent_hours: '평일 10:00~18:00, 접수는 24시간' };
  }

  tickets(userId?: string) {
    return userId
      ? this.db.prepare('SELECT * FROM tickets WHERE user_id = ? ORDER BY created_at').all(userId)
      : this.db.prepare('SELECT * FROM tickets ORDER BY created_at').all();
  }

  private newTicketId(prefix: string) {
    const n = (this.db.prepare('SELECT COUNT(*) AS n FROM tickets').get() as { n: number }).n + 1;
    return `${prefix}-${String(n).padStart(5, '0')}`;
  }
}
