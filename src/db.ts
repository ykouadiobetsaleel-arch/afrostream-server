import fs from 'fs';
import path from 'path';
import initSqlJs, { type Database } from 'sql.js';

/**
 * AfroStream v1 — SQLite storage (sql.js, pure JavaScript, no native build).
 * One file, no cloud, no account: the database lives next to the server
 * and is written to disk after every change.
 *
 * Money rules (cahier des charges v1):
 *  - Commission: 20% platform / 80% creator, applied when a payment is validated.
 *  - Withdrawal eligibility (private, creator's wallet screen only):
 *    verified account + 5 approved videos + 100 followers.
 *  - Payments are MANUAL in v1: Wave / Orange Money / MTN MoMo / Moov Money /
 *    Visa / Mastercard / PayPal + proof reference, validated by hand.
 */

export type UserRow = {
  id: string;
  email: string;
  name: string | null;
  password_hash: string;
  plan: string;
  phone: string | null;
  bio: string | null;
  avatar_url: string | null;
  is_admin: number;
  is_private: number;
  allow_messages: string; // 'everyone' | 'followers' | 'none'
  allow_comments: string; // 'everyone' | 'followers' | 'none'
  notifications: number;
  trial_used: number;
  banned: number;
  created_at: string;
};

export type CreatorRow = {
  id: string;
  user_id: string;
  display_name: string;
  bio: string | null;
  photo_url: string | null;
  verified: number;
  approved: number; // 1 = approved, 0 = pending, -1 = rejected
  goal_amount: number;
  is_featured: number;
  created_at: string;
};

export type VideoRow = {
  id: string;
  creator_id: string;
  title: string;
  description: string | null;
  format: string; // '16:9' | '9:16'
  access: string; // 'free' | 'vip' | 'premiere'
  status: string; // 'pending' | 'approved' | 'rejected'
  poster_url: string | null;
  video_url: string | null;
  cloudinary_public_id: string | null; // id Cloudinary (pour supprimer/regénérer la vidéo)
  duration_sec: number;
  views: number;
  shares: number;
  is_featured: number;
  created_at: string;
};

export type CommentRow = {
  id: string;
  video_id: string;
  user_id: string;
  text: string;
  created_at: string;
};

export type SubscriptionRow = {
  id: string;
  user_id: string;
  creator_id: string;
  plan: string; // 'trial' | 'monthly' | 'weekly'
  status: string; // 'trial' | 'pending_payment' | 'active' | 'expired'
  started_at: string | null;
  ends_at: string | null;
  created_at: string;
};

export type PaymentRow = {
  id: string;
  user_id: string;
  type: string; // 'vip' | 'donation' | 'premiere' | 'support_app'
  creator_id: string | null;
  amount_fcfa: number;
  method: string;
  proof_ref: string | null;
  status: string; // 'pending' | 'validated' | 'rejected'
  created_at: string;
  validated_by: string | null;
  validated_at: string | null;
};

export type LedgerRow = {
  id: string;
  owner: string; // 'platform' or a creator user_id
  kind: string; // 'credit' | 'debit'
  amount_fcfa: number;
  ref_type: string | null;
  ref_id: string | null;
  note: string | null;
  created_at: string;
};

export type WithdrawalRow = {
  id: string;
  creator_id: string;
  amount_fcfa: number;
  method: string;
  account_ref: string | null;
  status: string; // 'pending' | 'approved' | 'rejected' | 'paid'
  created_at: string;
};

export type MessageRow = {
  id: string;
  sender_id: string;
  receiver_id: string;
  text: string;
  created_at: string;
};

export type AnnouncementRow = {
  id: string;
  title: string;
  body: string;
  created_at: string;
};

export const ELIGIBILITY_MIN_VIDEOS = 5;
export const ELIGIBILITY_MIN_FOLLOWERS = 100;

const dbPath = process.env.DB_PATH || './data/app.db';
const resolved = path.resolve(dbPath);
fs.mkdirSync(path.dirname(resolved), { recursive: true });

let db: Database | null = null;

/** Load (or create) the database file and create the tables. Call once at startup. */
export async function initDb(): Promise<void> {
  const SQL = await initSqlJs();
  const existing = fs.existsSync(resolved) ? fs.readFileSync(resolved) : undefined;
  db = existing ? new SQL.Database(existing) : new SQL.Database();
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT,
      password_hash TEXT NOT NULL,
      plan TEXT NOT NULL DEFAULT 'free',
      phone TEXT,
      bio TEXT,
      avatar_url TEXT,
      is_admin INTEGER NOT NULL DEFAULT 0,
      is_private INTEGER NOT NULL DEFAULT 0,
      allow_messages TEXT NOT NULL DEFAULT 'everyone',
      allow_comments TEXT NOT NULL DEFAULT 'everyone',
      notifications INTEGER NOT NULL DEFAULT 1,
      trial_used INTEGER NOT NULL DEFAULT 0,
      banned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS creators (
      id TEXT PRIMARY KEY,
      user_id TEXT UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      display_name TEXT NOT NULL,
      bio TEXT,
      photo_url TEXT,
      verified INTEGER NOT NULL DEFAULT 0,
      approved INTEGER NOT NULL DEFAULT 0,
      goal_amount INTEGER NOT NULL DEFAULT 0,
      is_featured INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS videos (
      id TEXT PRIMARY KEY,
      creator_id TEXT NOT NULL REFERENCES creators(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT,
      format TEXT NOT NULL DEFAULT '16:9',
      access TEXT NOT NULL DEFAULT 'free',
      status TEXT NOT NULL DEFAULT 'pending',
      poster_url TEXT,
      video_url TEXT,
      cloudinary_public_id TEXT,
      duration_sec INTEGER NOT NULL DEFAULT 0,
      views INTEGER NOT NULL DEFAULT 0,
      shares INTEGER NOT NULL DEFAULT 0,
      is_featured INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS likes (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, video_id)
    );

    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY,
      video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS follows (
      follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      creator_id TEXT NOT NULL REFERENCES creators(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (follower_id, creator_id)
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      creator_id TEXT NOT NULL REFERENCES creators(id) ON DELETE CASCADE,
      plan TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending_payment',
      started_at TEXT,
      ends_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      creator_id TEXT REFERENCES creators(id) ON DELETE SET NULL,
      amount_fcfa INTEGER NOT NULL,
      method TEXT NOT NULL,
      proof_ref TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      validated_by TEXT,
      validated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS ledger (
      id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      kind TEXT NOT NULL,
      amount_fcfa INTEGER NOT NULL,
      ref_type TEXT,
      ref_id TEXT,
      note TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS withdrawals (
      id TEXT PRIMARY KEY,
      creator_id TEXT NOT NULL REFERENCES creators(id) ON DELETE CASCADE,
      amount_fcfa INTEGER NOT NULL,
      method TEXT NOT NULL,
      account_ref TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      receiver_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS blocked (
      blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (blocker_id, blocked_id)
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS announcements (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  // Migration : les bases créées avant la vraie vidéo n'ont pas la colonne
  // cloudinary_public_id — on l'ajoute sans toucher aux données existantes.
  const videoColumns = queryAll<{ name: string }>('PRAGMA table_info(videos)', []);
  if (!videoColumns.some((c) => c.name === 'cloudinary_public_id')) {
    db.run('ALTER TABLE videos ADD COLUMN cloudinary_public_id TEXT');
  }
  // Default settings (only when missing).
  run(
    `INSERT OR IGNORE INTO settings (key, value) VALUES
      ('vip_monthly_price', '1000'),
      ('vip_weekly_price', '500'),
      ('commission_pct', '20'),
      ('trial_days', '3')`,
    [],
  );
  persist();
  // Seed content the first time the database is created (users table empty).
  const { seedIfEmpty } = await import('./seed.js');
  await seedIfEmpty();
  persist();
}

function getDb(): Database {
  if (!db) throw new Error('Database not initialized. Call initDb() first.');
  return db;
}

/** Write the in-memory database back to its file. */
function persist(): void {
  const data = getDb().export();
  fs.writeFileSync(resolved, Buffer.from(data));
}

export function queryOne<T extends Record<string, unknown>>(sql: string, params: unknown[]): T | undefined {
  const stmt = getDb().prepare(sql);
  try {
    stmt.bind(params as never[]);
    if (!stmt.step()) return undefined;
    return stmt.getAsObject() as T;
  } finally {
    stmt.free();
  }
}

export function queryAll<T extends Record<string, unknown>>(sql: string, params: unknown[]): T[] {
  const stmt = getDb().prepare(sql);
  const rows: T[] = [];
  try {
    stmt.bind(params as never[]);
    while (stmt.step()) rows.push(stmt.getAsObject() as T);
    return rows;
  } finally {
    stmt.free();
  }
}

export function run(sql: string, params: unknown[]): void {
  const stmt = getDb().prepare(sql);
  try {
    stmt.bind(params as never[]);
    stmt.step();
  } finally {
    stmt.free();
  }
  persist();
}

// --- Users ---------------------------------------------------------------

export function countUsers(): number {
  return queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM users', [])?.n ?? 0;
}

export function findUserByEmail(email: string): UserRow | undefined {
  return queryOne<UserRow>('SELECT * FROM users WHERE email = ?', [email]);
}

export function findUserById(id: string): UserRow | undefined {
  return queryOne<UserRow>('SELECT * FROM users WHERE id = ?', [id]);
}

export function createUser(row: UserRow): void {
  run(
    `INSERT INTO users (id, email, name, password_hash, plan, phone, bio, avatar_url,
       is_admin, is_private, allow_messages, allow_comments, notifications, trial_used, banned, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id, row.email, row.name, row.password_hash, row.plan, row.phone, row.bio, row.avatar_url,
      row.is_admin, row.is_private, row.allow_messages, row.allow_comments, row.notifications,
      row.trial_used, row.banned, row.created_at,
    ],
  );
}

export function updateUser(id: string, patch: Partial<Pick<UserRow, 'name' | 'password_hash' | 'plan' | 'phone' | 'bio' | 'avatar_url' | 'is_admin' | 'is_private' | 'allow_messages' | 'allow_comments' | 'notifications' | 'trial_used' | 'banned'>>): void {
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    sets.push(`${key} = ?`);
    params.push(value);
  }
  if (sets.length === 0) return;
  params.push(id);
  run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, params);
}

export function listUsers(): UserRow[] {
  return queryAll<UserRow>('SELECT * FROM users ORDER BY created_at DESC', []);
}

// --- Settings ------------------------------------------------------------

export function getSetting(key: string): string | undefined {
  return queryOne<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key])?.value;
}

export function getSettingInt(key: string, fallback: number): number {
  const raw = getSetting(key);
  const n = raw === undefined ? NaN : parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

export function setSetting(key: string, value: string): void {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, value]);
}

export function allSettings(): Record<string, string> {
  const rows = queryAll<{ key: string; value: string }>('SELECT key, value FROM settings ORDER BY key', []);
  const out: Record<string, string> = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

// --- Creators ------------------------------------------------------------

export function findCreatorByUserId(userId: string): CreatorRow | undefined {
  return queryOne<CreatorRow>('SELECT * FROM creators WHERE user_id = ?', [userId]);
}

export function findCreatorById(id: string): CreatorRow | undefined {
  return queryOne<CreatorRow>('SELECT * FROM creators WHERE id = ?', [id]);
}

export function listCreators(approvedOnly: boolean): CreatorRow[] {
  return queryAll<CreatorRow>(
    approvedOnly
      ? 'SELECT * FROM creators WHERE approved = 1 ORDER BY is_featured DESC, created_at DESC'
      : 'SELECT * FROM creators ORDER BY created_at DESC',
    [],
  );
}

export function listCreatorsByStatus(status: 'pending' | 'approved' | 'rejected'): CreatorRow[] {
  const approved = status === 'approved' ? 1 : status === 'rejected' ? -1 : 0;
  return queryAll<CreatorRow>('SELECT * FROM creators WHERE approved = ? ORDER BY created_at DESC', [approved]);
}

export function createCreator(row: CreatorRow): void {
  run(
    'INSERT INTO creators (id, user_id, display_name, bio, photo_url, verified, approved, goal_amount, is_featured, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [row.id, row.user_id, row.display_name, row.bio, row.photo_url, row.verified, row.approved, row.goal_amount, row.is_featured, row.created_at],
  );
}

export function updateCreator(id: string, patch: Partial<Pick<CreatorRow, 'display_name' | 'bio' | 'photo_url' | 'verified' | 'approved' | 'goal_amount' | 'is_featured'>>): void {
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    sets.push(`${key} = ?`);
    params.push(value);
  }
  if (sets.length === 0) return;
  params.push(id);
  run(`UPDATE creators SET ${sets.join(', ')} WHERE id = ?`, params);
}

export function countFollowers(creatorId: string): number {
  return queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM follows WHERE creator_id = ?', [creatorId])?.n ?? 0;
}

export function countApprovedVideos(creatorId: string): number {
  return queryOne<{ n: number }>("SELECT COUNT(*) AS n FROM videos WHERE creator_id = ? AND status = 'approved'", [creatorId])?.n ?? 0;
}

/** Withdrawal eligibility: verified + 5 approved videos + 100 followers. */
export function creatorEligibility(creator: CreatorRow): {
  verified: boolean;
  videosPublished: number;
  followers: number;
  eligible: boolean;
} {
  const videosPublished = countApprovedVideos(creator.id);
  const followers = countFollowers(creator.id);
  const verified = creator.verified === 1;
  return {
    verified,
    videosPublished,
    followers,
    eligible: verified && videosPublished >= ELIGIBILITY_MIN_VIDEOS && followers >= ELIGIBILITY_MIN_FOLLOWERS,
  };
}

// --- Videos --------------------------------------------------------------

export type VideoWithMeta = VideoRow & {
  creator_display_name: string | null;
  likes_count: number;
  comments_count: number;
};

const VIDEO_META_SELECT = `
  SELECT v.*,
    c.display_name AS creator_display_name,
    (SELECT COUNT(*) FROM likes l WHERE l.video_id = v.id) AS likes_count,
    (SELECT COUNT(*) FROM comments cm WHERE cm.video_id = v.id) AS comments_count
  FROM videos v
  LEFT JOIN creators c ON c.id = v.creator_id`;

export function listApprovedVideos(filters: { creator_id?: string; format?: string; access?: string; q?: string }): VideoWithMeta[] {
  const where = ["v.status = 'approved'"];
  const params: unknown[] = [];
  if (filters.creator_id) { where.push('v.creator_id = ?'); params.push(filters.creator_id); }
  if (filters.format) { where.push('v.format = ?'); params.push(filters.format); }
  if (filters.access) { where.push('v.access = ?'); params.push(filters.access); }
  if (filters.q) { where.push('(v.title LIKE ? OR v.description LIKE ?)'); params.push(`%${filters.q}%`, `%${filters.q}%`); }
  return queryAll<VideoWithMeta>(`${VIDEO_META_SELECT} WHERE ${where.join(' AND ')} ORDER BY v.created_at DESC`, params);
}

export function listVideosByStatus(status: string): VideoWithMeta[] {
  return queryAll<VideoWithMeta>(`${VIDEO_META_SELECT} WHERE v.status = ? ORDER BY v.created_at DESC`, [status]);
}

export function listVideosByCreator(creatorId: string, approvedOnly: boolean): VideoWithMeta[] {
  return approvedOnly
    ? queryAll<VideoWithMeta>(`${VIDEO_META_SELECT} WHERE v.creator_id = ? AND v.status = 'approved' ORDER BY v.created_at DESC`, [creatorId])
    : queryAll<VideoWithMeta>(`${VIDEO_META_SELECT} WHERE v.creator_id = ? ORDER BY v.created_at DESC`, [creatorId]);
}

export function findVideoById(id: string): VideoRow | undefined {
  return queryOne<VideoRow>('SELECT * FROM videos WHERE id = ?', [id]);
}

export function findVideoWithMeta(id: string): VideoWithMeta | undefined {
  return queryOne<VideoWithMeta>(`${VIDEO_META_SELECT} WHERE v.id = ?`, [id]);
}

export function createVideo(row: VideoRow): void {
  run(
    `INSERT INTO videos (id, creator_id, title, description, format, access, status, poster_url, video_url,
       cloudinary_public_id, duration_sec, views, shares, is_featured, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [row.id, row.creator_id, row.title, row.description, row.format, row.access, row.status, row.poster_url, row.video_url, row.cloudinary_public_id, row.duration_sec, row.views, row.shares, row.is_featured, row.created_at],
  );
}

export function updateVideoStatus(id: string, status: string): void {
  run('UPDATE videos SET status = ? WHERE id = ?', [status, id]);
}

export function bumpVideoViews(id: string): void {
  run('UPDATE videos SET views = views + 1 WHERE id = ?', [id]);
}

export function bumpVideoShares(id: string): void {
  run('UPDATE videos SET shares = shares + 1 WHERE id = ?', [id]);
}

// --- Likes / comments / follows ------------------------------------------

export function hasLiked(userId: string, videoId: string): boolean {
  return !!queryOne<{ user_id: string }>('SELECT user_id FROM likes WHERE user_id = ? AND video_id = ?', [userId, videoId]);
}

export function addLike(userId: string, videoId: string): void {
  run('INSERT OR IGNORE INTO likes (user_id, video_id, created_at) VALUES (?, ?, ?)', [userId, videoId, new Date().toISOString()]);
}

export function removeLike(userId: string, videoId: string): void {
  run('DELETE FROM likes WHERE user_id = ? AND video_id = ?', [userId, videoId]);
}

export function countLikes(videoId: string): number {
  return queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM likes WHERE video_id = ?', [videoId])?.n ?? 0;
}

export function listComments(videoId: string): Array<CommentRow & { user_name: string | null }> {
  return queryAll<CommentRow & { user_name: string | null }>(
    `SELECT cm.*, u.name AS user_name FROM comments cm
     LEFT JOIN users u ON u.id = cm.user_id
     WHERE cm.video_id = ? ORDER BY cm.created_at ASC`,
    [videoId],
  );
}

export function countComments(videoId: string): number {
  return queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM comments WHERE video_id = ?', [videoId])?.n ?? 0;
}

export function addComment(row: CommentRow): void {
  run('INSERT INTO comments (id, video_id, user_id, text, created_at) VALUES (?, ?, ?, ?, ?)', [row.id, row.video_id, row.user_id, row.text, row.created_at]);
}

export function isFollowing(followerId: string, creatorId: string): boolean {
  return !!queryOne<{ follower_id: string }>('SELECT follower_id FROM follows WHERE follower_id = ? AND creator_id = ?', [followerId, creatorId]);
}

export function addFollow(followerId: string, creatorId: string): void {
  run('INSERT OR IGNORE INTO follows (follower_id, creator_id, created_at) VALUES (?, ?, ?)', [followerId, creatorId, new Date().toISOString()]);
}

export function removeFollow(followerId: string, creatorId: string): void {
  run('DELETE FROM follows WHERE follower_id = ? AND creator_id = ?', [followerId, creatorId]);
}

// --- Subscriptions ---------------------------------------------------------

export function createSubscription(row: SubscriptionRow): void {
  run(
    'INSERT INTO subscriptions (id, user_id, creator_id, plan, status, started_at, ends_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [row.id, row.user_id, row.creator_id, row.plan, row.status, row.started_at, row.ends_at, row.created_at],
  );
}

export function updateSubscription(id: string, patch: Partial<Pick<SubscriptionRow, 'plan' | 'status' | 'started_at' | 'ends_at'>>): void {
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    sets.push(`${key} = ?`);
    params.push(value);
  }
  if (sets.length === 0) return;
  params.push(id);
  run(`UPDATE subscriptions SET ${sets.join(', ')} WHERE id = ?`, params);
}

export function listSubscriptionsByUser(userId: string): Array<SubscriptionRow & { creator_display_name: string | null }> {
  return queryAll<SubscriptionRow & { creator_display_name: string | null }>(
    `SELECT s.*, c.display_name AS creator_display_name FROM subscriptions s
     LEFT JOIN creators c ON c.id = s.creator_id
     WHERE s.user_id = ? ORDER BY s.created_at DESC`,
    [userId],
  );
}

export function findPendingSubscription(userId: string, creatorId: string): SubscriptionRow | undefined {
  return queryOne<SubscriptionRow>(
    "SELECT * FROM subscriptions WHERE user_id = ? AND creator_id = ? AND status = 'pending_payment' ORDER BY created_at DESC LIMIT 1",
    [userId, creatorId],
  );
}

export function hasActiveSubscription(userId: string, creatorId: string): boolean {
  const now = new Date().toISOString();
  return !!queryOne<{ id: string }>(
    `SELECT id FROM subscriptions WHERE user_id = ? AND creator_id = ?
     AND status IN ('active', 'trial') AND (ends_at IS NULL OR ends_at > ?) LIMIT 1`,
    [userId, creatorId, now],
  );
}

/** True when the user has any non-expired VIP trial or subscription (any creator). */
export function hasActiveVip(userId: string): boolean {
  const now = new Date().toISOString();
  return !!queryOne<{ id: string }>(
    `SELECT id FROM subscriptions WHERE user_id = ?
     AND status IN ('active', 'trial') AND (ends_at IS NULL OR ends_at > ?) LIMIT 1`,
    [userId, now],
  );
}

// --- Payments --------------------------------------------------------------

export function createPayment(row: PaymentRow): void {
  run(
    `INSERT INTO payments (id, user_id, type, creator_id, amount_fcfa, method, proof_ref, status, created_at, validated_by, validated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [row.id, row.user_id, row.type, row.creator_id, row.amount_fcfa, row.method, row.proof_ref, row.status, row.created_at, row.validated_by, row.validated_at],
  );
}

export function findPaymentById(id: string): PaymentRow | undefined {
  return queryOne<PaymentRow>('SELECT * FROM payments WHERE id = ?', [id]);
}

export function listPayments(filter: { user_id?: string; status?: string }): PaymentRow[] {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filter.user_id) { where.push('user_id = ?'); params.push(filter.user_id); }
  if (filter.status) { where.push('status = ?'); params.push(filter.status); }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return queryAll<PaymentRow>(`SELECT * FROM payments ${clause} ORDER BY created_at DESC`, params);
}

export function updatePayment(id: string, patch: Partial<Pick<PaymentRow, 'status' | 'validated_by' | 'validated_at'>>): void {
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    sets.push(`${key} = ?`);
    params.push(value);
  }
  if (sets.length === 0) return;
  params.push(id);
  run(`UPDATE payments SET ${sets.join(', ')} WHERE id = ?`, params);
}

export function sumValidatedPayments(type?: string): number {
  if (type) {
    return queryOne<{ s: number }>("SELECT COALESCE(SUM(amount_fcfa), 0) AS s FROM payments WHERE status = 'validated' AND type = ?", [type])?.s ?? 0;
  }
  return queryOne<{ s: number }>("SELECT COALESCE(SUM(amount_fcfa), 0) AS s FROM payments WHERE status = 'validated'", [])?.s ?? 0;
}

// --- Ledger ------------------------------------------------------------------

export function addLedger(row: LedgerRow): void {
  run(
    'INSERT INTO ledger (id, owner, kind, amount_fcfa, ref_type, ref_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [row.id, row.owner, row.kind, row.amount_fcfa, row.ref_type, row.ref_id, row.note, row.created_at],
  );
}

/** Balance = sum(credits) - sum(debits) for an owner ('platform' or a creator user_id). */
export function balanceForOwner(owner: string): number {
  const credits = queryOne<{ s: number }>('SELECT COALESCE(SUM(amount_fcfa), 0) AS s FROM ledger WHERE owner = ? AND kind = \'credit\'', [owner])?.s ?? 0;
  const debits = queryOne<{ s: number }>('SELECT COALESCE(SUM(amount_fcfa), 0) AS s FROM ledger WHERE owner = ? AND kind = \'debit\'', [owner])?.s ?? 0;
  return credits - debits;
}

export function totalCredits(owner: string): number {
  return queryOne<{ s: number }>('SELECT COALESCE(SUM(amount_fcfa), 0) AS s FROM ledger WHERE owner = ? AND kind = \'credit\'', [owner])?.s ?? 0;
}

export function totalDebits(owner: string): number {
  return queryOne<{ s: number }>('SELECT COALESCE(SUM(amount_fcfa), 0) AS s FROM ledger WHERE owner = ? AND kind = \'debit\'', [owner])?.s ?? 0;
}

export function ledgerForOwner(owner: string, limit = 50): LedgerRow[] {
  return queryAll<LedgerRow>('SELECT * FROM ledger WHERE owner = ? ORDER BY created_at DESC LIMIT ?', [owner, limit]);
}

/**
 * Apply the platform/creator split of a validated amount.
 * `creatorUserId` is null when the money goes to the platform itself
 * (support_app, or a payment with no creator): 100% platform.
 * Returns { creatorShare, platformShare }.
 */
export function applySplit(amount: number, creatorUserId: string | null, refType: string, refId: string): { creatorShare: number; platformShare: number } {
  const commissionPct = getSettingInt('commission_pct', 20);
  const platformShare = creatorUserId ? Math.round((amount * commissionPct) / 100) : amount;
  const creatorShare = amount - platformShare;
  const now = new Date().toISOString();
  if (creatorUserId && creatorShare > 0) {
    addLedger({ id: `${refId}-creator`, owner: creatorUserId, kind: 'credit', amount_fcfa: creatorShare, ref_type: refType, ref_id: refId, note: `${refType} — part créateur (${100 - commissionPct}%)`, created_at: now });
  }
  addLedger({ id: `${refId}-platform`, owner: 'platform', kind: 'credit', amount_fcfa: platformShare, ref_type: refType, ref_id: refId, note: creatorUserId ? `${refType} — commission plateforme (${commissionPct}%)` : `${refType} — fonds plateforme (100%)`, created_at: now });
  return { creatorShare, platformShare };
}

// --- Withdrawals -------------------------------------------------------------

export function createWithdrawal(row: WithdrawalRow): void {
  run(
    'INSERT INTO withdrawals (id, creator_id, amount_fcfa, method, account_ref, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [row.id, row.creator_id, row.amount_fcfa, row.method, row.account_ref, row.status, row.created_at],
  );
}

export function findWithdrawalById(id: string): WithdrawalRow | undefined {
  return queryOne<WithdrawalRow>('SELECT * FROM withdrawals WHERE id = ?', [id]);
}

export function listWithdrawals(filter: { creator_id?: string; status?: string }): WithdrawalRow[] {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filter.creator_id) { where.push('creator_id = ?'); params.push(filter.creator_id); }
  if (filter.status) { where.push('status = ?'); params.push(filter.status); }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return queryAll<WithdrawalRow>(`SELECT * FROM withdrawals ${clause} ORDER BY created_at DESC`, params);
}

export function updateWithdrawalStatus(id: string, status: string): void {
  run('UPDATE withdrawals SET status = ? WHERE id = ?', [status, id]);
}

export function sumPaidWithdrawals(): number {
  return queryOne<{ s: number }>("SELECT COALESCE(SUM(amount_fcfa), 0) AS s FROM withdrawals WHERE status = 'paid'", [])?.s ?? 0;
}

// --- Messages / blocking -------------------------------------------------------

export function createMessage(row: MessageRow): void {
  run('INSERT INTO messages (id, sender_id, receiver_id, text, created_at) VALUES (?, ?, ?, ?, ?)', [row.id, row.sender_id, row.receiver_id, row.text, row.created_at]);
}

export function listMessagesBetween(a: string, b: string, limit = 200): MessageRow[] {
  return queryAll<MessageRow>(
    `SELECT * FROM messages WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?) ORDER BY created_at ASC LIMIT ?`,
    [a, b, b, a, limit],
  );
}

export type ConversationRow = {
  other_id: string;
  other_name: string | null;
  other_email: string;
  last_text: string;
  last_at: string;
};

export function listConversations(userId: string): ConversationRow[] {
  return queryAll<ConversationRow>(
    `SELECT
       CASE WHEN m.sender_id = ? THEN m.receiver_id ELSE m.sender_id END AS other_id,
       u.name AS other_name,
       u.email AS other_email,
       m.text AS last_text,
       m.created_at AS last_at
     FROM messages m
     JOIN users u ON u.id = CASE WHEN m.sender_id = ? THEN m.receiver_id ELSE m.sender_id END
     WHERE (m.sender_id = ? OR m.receiver_id = ?)
       AND m.created_at = (
         SELECT MAX(m2.created_at) FROM messages m2
         WHERE (m2.sender_id = m.sender_id AND m2.receiver_id = m.receiver_id)
            OR (m2.sender_id = m.receiver_id AND m2.receiver_id = m.sender_id)
       )
     ORDER BY m.created_at DESC`,
    [userId, userId, userId, userId],
  );
}

export function isBlocked(blockerId: string, blockedId: string): boolean {
  return !!queryOne<{ blocker_id: string }>('SELECT blocker_id FROM blocked WHERE blocker_id = ? AND blocked_id = ?', [blockerId, blockedId]);
}

export function addBlock(blockerId: string, blockedId: string): void {
  run('INSERT OR IGNORE INTO blocked (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)', [blockerId, blockedId, new Date().toISOString()]);
}

export function removeBlock(blockerId: string, blockedId: string): void {
  run('DELETE FROM blocked WHERE blocker_id = ? AND blocked_id = ?', [blockerId, blockedId]);
}

export function listBlockedBy(userId: string): Array<{ blocked_id: string; name: string | null; email: string; created_at: string }> {
  return queryAll<{ blocked_id: string; name: string | null; email: string; created_at: string }>(
    `SELECT b.blocked_id, u.name, u.email, b.created_at FROM blocked b
     LEFT JOIN users u ON u.id = b.blocked_id WHERE b.blocker_id = ? ORDER BY b.created_at DESC`,
    [userId],
  );
}

// --- Announcements -------------------------------------------------------------

export function listAnnouncements(): AnnouncementRow[] {
  return queryAll<AnnouncementRow>('SELECT * FROM announcements ORDER BY created_at DESC', []);
}

export function createAnnouncement(row: AnnouncementRow): void {
  run('INSERT INTO announcements (id, title, body, created_at) VALUES (?, ?, ?, ?)', [row.id, row.title, row.body, row.created_at]);
}

export function deleteAnnouncement(id: string): void {
  run('DELETE FROM announcements WHERE id = ?', [id]);
}

// --- Admin counts --------------------------------------------------------------

export function countPendingCreators(): number {
  return queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM creators WHERE approved = 0', [])?.n ?? 0;
}

export function countPendingVideos(): number {
  return queryOne<{ n: number }>("SELECT COUNT(*) AS n FROM videos WHERE status = 'pending'", [])?.n ?? 0;
}

export function countPendingPayments(): number {
  return queryOne<{ n: number }>("SELECT COUNT(*) AS n FROM payments WHERE status = 'pending'", [])?.n ?? 0;
}

export function countPendingWithdrawals(): number {
  return queryOne<{ n: number }>("SELECT COUNT(*) AS n FROM withdrawals WHERE status = 'pending'", [])?.n ?? 0;
}

export function countCreators(): number {
  return queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM creators', [])?.n ?? 0;
}

export function sumCreatorGoals(): number {
  return queryOne<{ s: number }>('SELECT COALESCE(SUM(goal_amount), 0) AS s FROM creators WHERE approved = 1', [])?.s ?? 0;
}
