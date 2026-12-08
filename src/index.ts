import 'dotenv/config';
import cors from 'cors';
import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import multer from 'multer';
import os from 'os';
import path from 'path';
import { checkPassword, hashPassword, requireAdmin, requireAuth, signToken, toPublicUser, type AuthRequest } from './auth.js';
import { cloudinaryConfigured, cloudinaryMockEnabled, formatFromDimensions, uploadVideoToCloudinary } from './cloudinary.js';
import {
  addBlock,
  addComment,
  addFollow,
  addLedger,
  addLike,
  allSettings,
  applySplit,
  balanceForOwner,
  bumpVideoShares,
  bumpVideoViews,
  countApprovedVideos,
  countCreators,
  countFollowers,
  countLikes,
  countPendingCreators,
  countPendingPayments,
  countPendingVideos,
  countPendingWithdrawals,
  countUsers,
  createAnnouncement,
  createCreator,
  createMessage,
  createPayment,
  createSubscription,
  createUser,
  createVideo,
  createWithdrawal,
  creatorEligibility,
  deleteAnnouncement,
  findCreatorById,
  findCreatorByUserId,
  findPaymentById,
  findPendingSubscription,
  findUserByEmail,
  findUserById,
  findVideoById,
  findVideoWithMeta,
  findWithdrawalById,
  getSettingInt,
  hasActiveSubscription,
  hasLiked,
  initDb,
  isBlocked,
  isFollowing,
  ledgerForOwner,
  listAnnouncements,
  listBlockedBy,
  listComments,
  listConversations,
  listCreators,
  listCreatorsByStatus,
  listMessagesBetween,
  listPayments,
  listSubscriptionsByUser,
  listUsers,
  listVideosByCreator,
  listVideosByStatus,
  listApprovedVideos,
  listWithdrawals,
  removeBlock,
  removeFollow,
  removeLike,
  setSetting,
  sumCreatorGoals,
  sumPaidWithdrawals,
  sumValidatedPayments,
  totalCredits,
  totalDebits,
  updateCreator,
  updatePayment,
  updateSubscription,
  updateUser,
  updateVideoStatus,
  updateWithdrawalStatus,
  ELIGIBILITY_MIN_FOLLOWERS,
  ELIGIBILITY_MIN_VIDEOS,
  type CreatorRow,
  type VideoWithMeta,
} from './db.js';

/**
 * AfroStream — backend API v1.
 * Accounts, videos, creators, VIP (trial + manual subscriptions), wallet,
 * manual payments, support funds, withdrawals, messages, admin.
 * No paid services, no AI: SQLite file + JWT.
 *
 * Video storage: Cloudinary free tier (no card, 25 credits/month, video
 * max 100 MB). The free Render plan has no persistent disk, so a video
 * file must never stay on this server: uploads go to a temp file, then
 * straight to Cloudinary (signed, server-side — the keys never leave
 * this server), and the temp file is deleted. Only the Cloudinary URLs
 * are stored in the database.
 *
 * Payments are MANUAL in v1: the fan pays with Wave / Orange Money /
 * MTN MoMo / Moov Money / Visa / Mastercard / PayPal and sends a proof
 * reference; the admin validates it by hand and the money is split
 * 20% platform / 80% creator. No payment API is ever called.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** All payment methods offered everywhere money is paid (cahier des charges v1). */
export const PAYMENT_METHODS = ['Wave', 'Orange Money', 'MTN MoMo', 'Moov Money', 'Visa', 'Mastercard', 'PayPal'] as const;
export const WITHDRAWAL_METHODS = ['Wave', 'Orange Money', 'MTN MoMo', 'Moov Money'] as const;
const PAYMENT_TYPES = ['vip', 'donation', 'premiere', 'support_app'] as const;

function isPaymentMethod(v: unknown): v is (typeof PAYMENT_METHODS)[number] {
  return typeof v === 'string' && (PAYMENT_METHODS as readonly string[]).includes(v);
}

/** Express 5 types params as string | string[] — route params here are single strings. */
function param(req: Request, name: string): string {
  return String(req.params[name]);
}

function toPublicCreator(row: CreatorRow | undefined): object | null {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    displayName: row.display_name,
    bio: row.bio,
    photoUrl: row.photo_url,
    verified: row.verified === 1,
    approved: row.approved,
    goalAmount: row.goal_amount,
    isFeatured: row.is_featured === 1,
    followersCount: countFollowers(row.id),
    videosPublished: countApprovedVideos(row.id),
    createdAt: row.created_at,
  };
}

function toPublicVideo(row: VideoWithMeta): object {
  return {
    id: row.id,
    creatorId: row.creator_id,
    creatorName: row.creator_display_name,
    title: row.title,
    description: row.description,
    format: row.format,
    access: row.access,
    status: row.status,
    posterUrl: row.poster_url,
    videoUrl: row.video_url,
    durationSec: row.duration_sec,
    views: row.views,
    shares: row.shares,
    isFeatured: row.is_featured === 1,
    likesCount: row.likes_count,
    commentsCount: row.comments_count,
    createdAt: row.created_at,
  };
}

function vipPrice(plan: 'monthly' | 'weekly'): number {
  return plan === 'monthly' ? getSettingInt('vip_monthly_price', 1000) : getSettingInt('vip_weekly_price', 500);
}

function trialDays(): number {
  return getSettingInt('trial_days', 3);
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

const app = express();
app.use(cors({ origin: process.env.CORS_ORIGIN || '*' }));
app.use(express.json({ limit: '1mb' }));

app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', service: 'afrostream-server', version: '1.0.0', time: new Date().toISOString() });
});

// --- Auth ---------------------------------------------------------------

app.post('/auth/register', async (req: Request, res: Response) => {
  const { email, password, name } = (req.body ?? {}) as { email?: unknown; password?: unknown; name?: unknown };
  if (typeof email !== 'string' || !EMAIL_RE.test(email)) {
    res.status(400).json({ error: 'invalid_email', message: 'A valid email address is required.' });
    return;
  }
  if (typeof password !== 'string' || password.length < 8) {
    res.status(400).json({ error: 'weak_password', message: 'Password must be at least 8 characters.' });
    return;
  }
  if (name !== undefined && typeof name !== 'string') {
    res.status(400).json({ error: 'invalid_name', message: 'Name must be a string.' });
    return;
  }
  const normalizedEmail = email.trim().toLowerCase();
  if (findUserByEmail(normalizedEmail)) {
    res.status(409).json({ error: 'email_taken', message: 'An account already exists for this email.' });
    return;
  }
  const passwordHash = await hashPassword(password);
  const now = new Date().toISOString();
  const user = {
    id: crypto.randomUUID(),
    email: normalizedEmail,
    name: typeof name === 'string' && name.trim() ? name.trim() : null,
    password_hash: passwordHash,
    plan: 'free',
    phone: null,
    bio: null,
    avatar_url: null,
    is_admin: 0,
    is_private: 0,
    allow_messages: 'everyone',
    allow_comments: 'everyone',
    notifications: 1,
    trial_used: 0,
    banned: 0,
    created_at: now,
  };
  createUser(user);
  res.status(201).json({ user: toPublicUser(user), token: signToken(user.id) });
});

app.post('/auth/login', async (req: Request, res: Response) => {
  const { email, password } = (req.body ?? {}) as { email?: unknown; password?: unknown };
  if (typeof email !== 'string' || typeof password !== 'string') {
    res.status(400).json({ error: 'invalid_request', message: 'Email and password are required.' });
    return;
  }
  const user = findUserByEmail(email.trim().toLowerCase());
  if (!user || !(await checkPassword(password, user.password_hash))) {
    res.status(401).json({ error: 'invalid_credentials', message: 'Email or password is incorrect.' });
    return;
  }
  if (user.banned === 1) {
    res.status(403).json({ error: 'banned', message: 'This account has been banned.' });
    return;
  }
  res.json({ user: toPublicUser(user), token: signToken(user.id) });
});

app.post('/auth/change-password', requireAuth, async (req: AuthRequest, res: Response) => {
  const { currentPassword, newPassword } = (req.body ?? {}) as { currentPassword?: unknown; newPassword?: unknown };
  if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
    res.status(400).json({ error: 'invalid_request', message: 'Current and new passwords are required.' });
    return;
  }
  if (newPassword.length < 8) {
    res.status(400).json({ error: 'weak_password', message: 'New password must be at least 8 characters.' });
    return;
  }
  if (!(await checkPassword(currentPassword, req.user!.password_hash))) {
    res.status(401).json({ error: 'invalid_credentials', message: 'Current password is incorrect.' });
    return;
  }
  updateUser(req.user!.id, { password_hash: await hashPassword(newPassword) });
  res.json({ ok: true, message: 'Password changed.' });
});

// --- Profile / settings ---------------------------------------------------

app.get('/me', requireAuth, (req: AuthRequest, res: Response) => {
  res.json({ user: toPublicUser(req.user!), creator: toPublicCreator(findCreatorByUserId(req.user!.id)) });
});

app.get('/me/settings', requireAuth, (req: AuthRequest, res: Response) => {
  res.json({ settings: toPublicUser(req.user!) });
});

app.put('/me/settings', requireAuth, (req: AuthRequest, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const patch: Parameters<typeof updateUser>[1] = {};
  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim()) {
      res.status(400).json({ error: 'invalid_setting', message: 'name must be a non-empty string.' });
      return;
    }
    patch.name = body.name.trim();
  }
  if (body.is_private !== undefined) {
    if (typeof body.is_private !== 'boolean') {
      res.status(400).json({ error: 'invalid_setting', message: 'is_private must be a boolean.' });
      return;
    }
    patch.is_private = body.is_private ? 1 : 0;
  }
  if (body.allow_messages !== undefined) {
    if (body.allow_messages !== 'everyone' && body.allow_messages !== 'followers' && body.allow_messages !== 'none') {
      res.status(400).json({ error: 'invalid_setting', message: "allow_messages must be 'everyone', 'followers' or 'none'." });
      return;
    }
    patch.allow_messages = body.allow_messages;
  }
  if (body.allow_comments !== undefined) {
    if (body.allow_comments !== 'everyone' && body.allow_comments !== 'followers' && body.allow_comments !== 'none') {
      res.status(400).json({ error: 'invalid_setting', message: "allow_comments must be 'everyone', 'followers' or 'none'." });
      return;
    }
    patch.allow_comments = body.allow_comments;
  }
  if (body.notifications !== undefined) {
    if (typeof body.notifications !== 'boolean') {
      res.status(400).json({ error: 'invalid_setting', message: 'notifications must be a boolean.' });
      return;
    }
    patch.notifications = body.notifications ? 1 : 0;
  }
  if (body.phone !== undefined) {
    if (body.phone !== null && typeof body.phone !== 'string') {
      res.status(400).json({ error: 'invalid_setting', message: 'phone must be a string.' });
      return;
    }
    patch.phone = body.phone as string | null;
  }
  if (body.bio !== undefined) {
    if (body.bio !== null && typeof body.bio !== 'string') {
      res.status(400).json({ error: 'invalid_setting', message: 'bio must be a string.' });
      return;
    }
    patch.bio = body.bio as string | null;
  }
  if (body.avatar_url !== undefined) {
    if (body.avatar_url !== null && typeof body.avatar_url !== 'string') {
      res.status(400).json({ error: 'invalid_setting', message: 'avatar_url must be a string.' });
      return;
    }
    patch.avatar_url = body.avatar_url as string | null;
  }
  updateUser(req.user!.id, patch);
  res.json({ user: toPublicUser(findUserById(req.user!.id)!) });
});

// --- Blocking ---------------------------------------------------------------

app.post('/me/block', requireAuth, (req: AuthRequest, res: Response) => {
  const { user_id } = (req.body ?? {}) as { user_id?: unknown };
  if (typeof user_id !== 'string' || !findUserById(user_id)) {
    res.status(404).json({ error: 'not_found', message: 'User not found.' });
    return;
  }
  if (user_id === req.user!.id) {
    res.status(400).json({ error: 'invalid_request', message: 'You cannot block yourself.' });
    return;
  }
  addBlock(req.user!.id, user_id);
  res.status(201).json({ blocked: user_id });
});

app.delete('/me/block/:userId', requireAuth, (req: AuthRequest, res: Response) => {
  removeBlock(req.user!.id, param(req, 'userId'));
  res.json({ unblocked: param(req, 'userId') });
});

app.get('/me/blocked', requireAuth, (req: AuthRequest, res: Response) => {
  res.json(listBlockedBy(req.user!.id));
});

// --- Home / search / announcements (public) ----------------------------------

app.get('/home', (_req: Request, res: Response) => {
  const approved = listApprovedVideos({});
  res.json({
    premieres: approved.filter((v) => v.access === 'premiere').map(toPublicVideo),
    featured: approved.filter((v) => v.is_featured === 1).map(toPublicVideo),
    // Toutes les autres vidéos approuvées, les plus récentes d'abord :
    // sans cette liste, une vidéo gratuite non mise en avant n'apparaissait
    // nulle part sur l'accueil.
    recent: approved.filter((v) => v.access !== 'premiere' && v.is_featured !== 1).map(toPublicVideo),
    creators: listCreators(true).map((c) => toPublicCreator(c)),
  });
});

app.get('/search', (req: Request, res: Response) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (!q) {
    res.json({ videos: [], creators: [] });
    return;
  }
  const videos = listApprovedVideos({ q });
  const creators = listCreators(true).filter((c) => c.display_name.toLowerCase().includes(q.toLowerCase()));
  res.json({ videos: videos.map(toPublicVideo), creators: creators.map((c) => toPublicCreator(c)) });
});

app.get('/announcements', (_req: Request, res: Response) => {
  res.json(listAnnouncements());
});

// --- Videos (public) ----------------------------------------------------------

app.get('/videos/mine', requireAuth, (req: AuthRequest, res: Response) => {
  const creator = findCreatorByUserId(req.user!.id);
  if (!creator) {
    res.status(400).json({ error: 'no_creator_profile', message: 'Only creators have videos.' });
    return;
  }
  res.json(listVideosByCreator(creator.id, false).map(toPublicVideo));
});

app.get('/videos', (req: Request, res: Response) => {
  const creatorId = typeof req.query.creator_id === 'string' ? req.query.creator_id : undefined;
  const format = typeof req.query.format === 'string' ? req.query.format : undefined;
  const access = typeof req.query.access === 'string' ? req.query.access : undefined;
  const q = typeof req.query.q === 'string' ? req.query.q : undefined;
  res.json(listApprovedVideos({ creator_id: creatorId, format, access, q }).map(toPublicVideo));
});

app.get('/videos/:id', (req: Request, res: Response) => {
  const video = findVideoWithMeta(param(req, 'id'));
  if (!video) {
    res.status(404).json({ error: 'not_found', message: 'Video not found.' });
    return;
  }
  res.json(toPublicVideo(video));
});

app.post('/videos/:id/view', (req: Request, res: Response) => {
  const video = findVideoById(param(req, 'id'));
  if (!video) {
    res.status(404).json({ error: 'not_found', message: 'Video not found.' });
    return;
  }
  bumpVideoViews(video.id);
  res.json({ views: video.views + 1 });
});

app.post('/videos/:id/share', requireAuth, (req: Request, res: Response) => {
  const video = findVideoById(param(req, 'id'));
  if (!video) {
    res.status(404).json({ error: 'not_found', message: 'Video not found.' });
    return;
  }
  bumpVideoShares(video.id);
  res.json({ shares: video.shares + 1 });
});

// --- Videos: likes & comments ---------------------------------------------------

app.post('/videos/:id/like', requireAuth, (req: AuthRequest, res: Response) => {
  const video = findVideoById(param(req, 'id'));
  if (!video) {
    res.status(404).json({ error: 'not_found', message: 'Video not found.' });
    return;
  }
  addLike(req.user!.id, video.id);
  res.json({ liked: true, likesCount: countLikes(video.id) });
});

app.delete('/videos/:id/like', requireAuth, (req: AuthRequest, res: Response) => {
  const video = findVideoById(param(req, 'id'));
  if (!video) {
    res.status(404).json({ error: 'not_found', message: 'Video not found.' });
    return;
  }
  removeLike(req.user!.id, video.id);
  res.json({ liked: false, likesCount: countLikes(video.id) });
});

app.get('/videos/:id/comments', (req: Request, res: Response) => {
  const video = findVideoById(param(req, 'id'));
  if (!video) {
    res.status(404).json({ error: 'not_found', message: 'Video not found.' });
    return;
  }
  res.json(listComments(video.id).map((c) => ({ id: c.id, videoId: c.video_id, userId: c.user_id, userName: c.user_name, text: c.text, createdAt: c.created_at })));
});

app.post('/videos/:id/comments', requireAuth, (req: AuthRequest, res: Response) => {
  const video = findVideoById(param(req, 'id'));
  if (!video) {
    res.status(404).json({ error: 'not_found', message: 'Video not found.' });
    return;
  }
  const { text } = (req.body ?? {}) as { text?: unknown };
  if (typeof text !== 'string' || !text.trim()) {
    res.status(400).json({ error: 'invalid_comment', message: 'Comment text is required.' });
    return;
  }
  const now = new Date().toISOString();
  const comment = { id: crypto.randomUUID(), video_id: video.id, user_id: req.user!.id, text: text.trim(), created_at: now };
  addComment(comment);
  res.status(201).json({ id: comment.id, videoId: video.id, userId: req.user!.id, userName: req.user!.name, text: comment.text, createdAt: now });
});

// --- Videos: publish (creator, approved only) ------------------------------------

app.post('/videos', requireAuth, (req: AuthRequest, res: Response) => {
  const creator = findCreatorByUserId(req.user!.id);
  if (!creator) {
    res.status(400).json({ error: 'no_creator_profile', message: 'Create a creator profile first (POST /creators/request).' });
    return;
  }
  if (creator.approved !== 1) {
    res.status(403).json({ error: 'creator_not_approved', message: 'Your creator account is waiting for admin approval.' });
    return;
  }
  const { title, description, format, access, poster_url, video_url, duration_sec } = (req.body ?? {}) as Record<string, unknown>;
  if (typeof title !== 'string' || !title.trim()) {
    res.status(400).json({ error: 'invalid_title', message: 'A title is required.' });
    return;
  }
  if (format !== undefined && format !== '16:9' && format !== '9:16') {
    res.status(400).json({ error: 'invalid_format', message: "Format must be '16:9' or '9:16'." });
    return;
  }
  if (access !== undefined && access !== 'free' && access !== 'vip' && access !== 'premiere') {
    res.status(400).json({ error: 'invalid_access', message: "Access must be 'free', 'vip' or 'premiere'." });
    return;
  }
  const now = new Date().toISOString();
  const video = {
    id: crypto.randomUUID(),
    creator_id: creator.id,
    title: title.trim(),
    description: typeof description === 'string' ? description : null,
    format: (format as string) ?? '16:9',
    access: (access as string) ?? 'free',
    status: 'pending',
    poster_url: typeof poster_url === 'string' ? poster_url : null,
    video_url: typeof video_url === 'string' ? video_url : null,
    cloudinary_public_id: null,
    duration_sec: typeof duration_sec === 'number' && Number.isInteger(duration_sec) && duration_sec >= 0 ? duration_sec : 0,
    views: 0,
    shares: 0,
    is_featured: 0,
    created_at: now,
  };
  createVideo(video);
  const created = findVideoWithMeta(video.id)!;
  res.status(201).json(toPublicVideo(created));
});

// --- Videos: real upload (file → Cloudinary → pending video) ------------------

// Cloudinary free plan: 100 MB max per video. The file is written to a
// temp file (never kept on the server — Render free has no persistent
// disk), then sent to Cloudinary in 6 MB chunks, then deleted.
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const uploadDir = path.join(os.tmpdir(), 'afrostream-uploads');
fs.mkdirSync(uploadDir, { recursive: true });
const videoUpload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (_req, file, cb) => {
      const safe = file.originalname.replace(/[^A-Za-z0-9._-]/g, '_');
      cb(null, `${crypto.randomUUID()}-${safe}`);
    },
  }),
  limits: { fileSize: MAX_VIDEO_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    // On accepte si le type MIME dit « vidéo » OU si l'extension est une
    // extension vidéo connue : certains clients (curl, téléphones) envoient
    // « application/octet-stream » pour un .mp4, et le vrai contrôle est
    // fait par Cloudinary qui refuse les fichiers non vidéo.
    const ext = path.extname(file.originalname).toLowerCase();
    const videoExt = ['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v', '.3gp'];
    if (file.mimetype.startsWith('video/') || videoExt.includes(ext)) cb(null, true);
    else cb(new Error('not_a_video'));
  },
});

/**
 * Upload a real video file (multipart/form-data, field `video`).
 * Auth + approved creator required. The video is created with status
 * `pending`: it only appears on the home page after admin approval
 * (POST /admin/videos/:id/approve). The creator sees it as "en attente"
 * in GET /videos/mine.
 * Body fields: title (required), description, access (free/vip/premiere),
 * format (16:9/9:16 — only a hint; the real format comes from the
 * video's dimensions when Cloudinary returns them).
 */
app.post('/videos/upload', requireAuth, (req: AuthRequest, res: Response) => {
  videoUpload.single('video')(req, res, (err: unknown) => {
    const file = (req as unknown as { file?: Express.Multer.File }).file;
    const cleanup = () => {
      if (file) fs.unlink(file.path, () => undefined);
    };
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      cleanup();
      res.status(413).json({
        error: 'video_too_large',
        message: 'La vidéo est trop lourde (maximum 100 Mo en offre gratuite). Réduis sa durée ou sa qualité et réessaie.',
      });
      return;
    }
    if (err instanceof Error && err.message === 'not_a_video') {
      cleanup();
      res.status(400).json({ error: 'not_a_video', message: 'Le fichier choisi n’est pas une vidéo.' });
      return;
    }
    if (err) {
      cleanup();
      console.error('Upload error:', err);
      res.status(400).json({ error: 'upload_failed', message: 'L’envoi de la vidéo a échoué. Réessaie.' });
      return;
    }
    void (async () => {
      try {
        if (!file) {
          res.status(400).json({ error: 'missing_video', message: 'Choisis un fichier vidéo à envoyer.' });
          return;
        }
        const creator = findCreatorByUserId(req.user!.id);
        if (!creator) {
          cleanup();
          res.status(400).json({ error: 'no_creator_profile', message: 'Crée d’abord un profil créateur (POST /creators/request).' });
          return;
        }
        if (creator.approved !== 1) {
          cleanup();
          res.status(403).json({ error: 'creator_not_approved', message: 'Ton compte créateur attend la validation de l’administrateur.' });
          return;
        }
        const body = (req.body ?? {}) as Record<string, unknown>;
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        if (!title) {
          cleanup();
          res.status(400).json({ error: 'invalid_title', message: 'Un titre est nécessaire.' });
          return;
        }
        const access = body.access === 'vip' || body.access === 'premiere' ? body.access : 'free';
        if (!cloudinaryConfigured() && !cloudinaryMockEnabled()) {
          cleanup();
          res.status(503).json({
            error: 'video_storage_not_configured',
            message: 'Le stockage vidéo n’est pas encore configuré sur le serveur. L’administrateur doit ajouter les clés Cloudinary.',
          });
          return;
        }
        const videoId = crypto.randomUUID();
        const uploaded = await uploadVideoToCloudinary(file.path, videoId);
        // The real format comes from the video's dimensions; the app's
        // hint is only used when Cloudinary gives no dimensions (mock).
        const detected = formatFromDimensions(uploaded.width, uploaded.height);
        const hinted = body.format === '9:16' ? '9:16' : '16:9';
        const now = new Date().toISOString();
        const video = {
          id: videoId,
          creator_id: creator.id,
          title,
          description: typeof body.description === 'string' ? body.description : null,
          format: detected ?? hinted,
          access,
          status: 'pending',
          poster_url: uploaded.thumbnailUrl,
          video_url: uploaded.secureUrl,
          cloudinary_public_id: uploaded.publicId,
          duration_sec: uploaded.durationSec,
          views: 0,
          shares: 0,
          is_featured: 0,
          created_at: now,
        };
        createVideo(video);
        cleanup();
        res.status(201).json(toPublicVideo(findVideoWithMeta(videoId)!));
      } catch (e) {
        cleanup();
        console.error('Cloudinary upload failed:', e);
        res.status(502).json({
          error: 'video_upload_failed',
          message: 'La vidéo n’a pas pu être envoyée au stockage. Vérifie ta connexion et réessaie.',
        });
      }
    })();
  });
});

// --- Creators ---------------------------------------------------------------------

app.get('/creators/me', requireAuth, (req: AuthRequest, res: Response) => {
  const creator = findCreatorByUserId(req.user!.id);
  if (!creator) {
    res.status(404).json({ error: 'not_found', message: 'No creator profile for this account.' });
    return;
  }
  res.json({ ...toPublicCreator(creator), eligibility: creatorEligibility(creator) });
});

app.get('/creators', (_req: Request, res: Response) => {
  res.json(listCreators(true).map((c) => toPublicCreator(c)));
});

app.get('/creators/:id', (req: Request, res: Response) => {
  const creator = findCreatorById(param(req, 'id'));
  if (!creator) {
    res.status(404).json({ error: 'not_found', message: 'Creator not found.' });
    return;
  }
  const videos = listVideosByCreator(creator.id, true);
  res.json({ ...toPublicCreator(creator), videos: videos.map(toPublicVideo), followersCount: countFollowers(creator.id) });
});

/** Become a creator: the profile waits for admin approval before publishing. */
app.post('/creators/request', requireAuth, (req: AuthRequest, res: Response) => {
  if (findCreatorByUserId(req.user!.id)) {
    res.status(409).json({ error: 'creator_exists', message: 'This account already has a creator profile.' });
    return;
  }
  const { display_name, bio } = (req.body ?? {}) as { display_name?: unknown; bio?: unknown };
  if (typeof display_name !== 'string' || !display_name.trim()) {
    res.status(400).json({ error: 'invalid_display_name', message: 'A creator name is required.' });
    return;
  }
  const now = new Date().toISOString();
  const creator = {
    id: crypto.randomUUID(),
    user_id: req.user!.id,
    display_name: display_name.trim(),
    bio: typeof bio === 'string' ? bio : null,
    photo_url: null,
    verified: 0,
    approved: 0,
    goal_amount: 0,
    is_featured: 0,
    created_at: now,
  };
  createCreator(creator);
  res.status(201).json(toPublicCreator(creator));
});

app.post('/creators/:id/follow', requireAuth, (req: AuthRequest, res: Response) => {
  const creator = findCreatorById(param(req, 'id'));
  if (!creator) {
    res.status(404).json({ error: 'not_found', message: 'Creator not found.' });
    return;
  }
  addFollow(req.user!.id, creator.id);
  res.json({ following: true, followersCount: countFollowers(creator.id) });
});

app.delete('/creators/:id/follow', requireAuth, (req: AuthRequest, res: Response) => {
  const creator = findCreatorById(param(req, 'id'));
  if (!creator) {
    res.status(404).json({ error: 'not_found', message: 'Creator not found.' });
    return;
  }
  removeFollow(req.user!.id, creator.id);
  res.json({ following: false, followersCount: countFollowers(creator.id) });
});

// --- VIP ---------------------------------------------------------------------------

/** 3-day free trial: no card, stops by itself, one trial per account. */
app.post('/vip/trial', requireAuth, (req: AuthRequest, res: Response) => {
  const { creator_id } = (req.body ?? {}) as { creator_id?: unknown };
  if (typeof creator_id !== 'string' || !findCreatorById(creator_id)) {
    res.status(404).json({ error: 'not_found', message: 'Creator not found.' });
    return;
  }
  if (req.user!.trial_used === 1) {
    res.status(400).json({ error: 'trial_used', message: 'The free trial can only be used once per account.' });
    return;
  }
  if (hasActiveSubscription(req.user!.id, creator_id)) {
    res.status(400).json({ error: 'already_subscribed', message: 'You already have an active subscription for this creator.' });
    return;
  }
  const now = new Date();
  const ends = new Date(now.getTime() + trialDays() * 24 * 60 * 60 * 1000);
  const sub = {
    id: crypto.randomUUID(),
    user_id: req.user!.id,
    creator_id,
    plan: 'trial',
    status: 'trial',
    started_at: now.toISOString(),
    ends_at: ends.toISOString(),
    created_at: now.toISOString(),
  };
  createSubscription(sub);
  updateUser(req.user!.id, { trial_used: 1, plan: 'vip' });
  res.status(201).json({ id: sub.id, creatorId: creator_id, plan: 'trial', status: 'trial', startedAt: sub.started_at, endsAt: sub.ends_at });
});

/**
 * Subscribe to VIP (monthly 1 000 FCFA or weekly 500 FCFA).
 * v1 is manual: this records the payment the fan must make and creates a
 * subscription in 'pending_payment'; the admin validates the proof, and
 * only then is the VIP activated.
 */
app.post('/vip/subscribe', requireAuth, (req: AuthRequest, res: Response) => {
  const { creator_id, plan, method, proof_ref } = (req.body ?? {}) as Record<string, unknown>;
  if (typeof creator_id !== 'string' || !findCreatorById(creator_id)) {
    res.status(404).json({ error: 'not_found', message: 'Creator not found.' });
    return;
  }
  if (plan !== 'monthly' && plan !== 'weekly') {
    res.status(400).json({ error: 'invalid_plan', message: "Plan must be 'monthly' (1 000 FCFA) or 'weekly' (500 FCFA)." });
    return;
  }
  if (!isPaymentMethod(method)) {
    res.status(400).json({ error: 'invalid_method', message: `Method must be one of: ${PAYMENT_METHODS.join(', ')}.` });
    return;
  }
  const amount = vipPrice(plan);
  const now = new Date().toISOString();
  const sub = {
    id: crypto.randomUUID(),
    user_id: req.user!.id,
    creator_id,
    plan,
    status: 'pending_payment',
    started_at: null,
    ends_at: null,
    created_at: now,
  };
  createSubscription(sub);
  const payment = {
    id: crypto.randomUUID(),
    user_id: req.user!.id,
    type: 'vip',
    creator_id,
    amount_fcfa: amount,
    method: method as string,
    proof_ref: typeof proof_ref === 'string' ? proof_ref : null,
    status: 'pending',
    created_at: now,
    validated_by: null,
    validated_at: null,
  };
  createPayment(payment);
  res.status(201).json({
    subscription: { id: sub.id, creatorId: creator_id, plan, status: 'pending_payment', createdAt: now },
    payment: { id: payment.id, type: 'vip', amountFcfa: amount, method, status: 'pending' },
    message: 'Pay the amount with the chosen method, then send the proof reference. The admin validates it and your VIP starts.',
  });
});

app.get('/vip/me', requireAuth, (req: AuthRequest, res: Response) => {
  res.json(
    listSubscriptionsByUser(req.user!.id).map((s) => ({
      id: s.id,
      creatorId: s.creator_id,
      creatorName: s.creator_display_name,
      plan: s.plan,
      status: s.status,
      startedAt: s.started_at,
      endsAt: s.ends_at,
      createdAt: s.created_at,
    })),
  );
});

// --- Payments (manual, v1) -----------------------------------------------------------

app.post('/payments', requireAuth, (req: AuthRequest, res: Response) => {
  const { type, creator_id, amount_fcfa, method, proof_ref } = (req.body ?? {}) as Record<string, unknown>;
  if (typeof type !== 'string' || !(PAYMENT_TYPES as readonly string[]).includes(type)) {
    res.status(400).json({ error: 'invalid_type', message: `Type must be one of: ${PAYMENT_TYPES.join(', ')}.` });
    return;
  }
  if (type !== 'support_app' && typeof creator_id === 'string' && !findCreatorById(creator_id)) {
    res.status(404).json({ error: 'not_found', message: 'Creator not found.' });
    return;
  }
  if (typeof amount_fcfa !== 'number' || !Number.isInteger(amount_fcfa) || amount_fcfa <= 0) {
    res.status(400).json({ error: 'invalid_amount', message: 'Amount must be a positive integer (FCFA).' });
    return;
  }
  if (!isPaymentMethod(method)) {
    res.status(400).json({ error: 'invalid_method', message: `Method must be one of: ${PAYMENT_METHODS.join(', ')}.` });
    return;
  }
  const now = new Date().toISOString();
  const payment = {
    id: crypto.randomUUID(),
    user_id: req.user!.id,
    type,
    creator_id: type === 'support_app' ? null : typeof creator_id === 'string' ? creator_id : null,
    amount_fcfa,
    method: method as string,
    proof_ref: typeof proof_ref === 'string' ? proof_ref : null,
    status: 'pending',
    created_at: now,
    validated_by: null,
    validated_at: null,
  };
  createPayment(payment);
  res.status(201).json(payment);
});

app.get('/payments/me', requireAuth, (req: AuthRequest, res: Response) => {
  res.json(listPayments({ user_id: req.user!.id }));
});

// --- Support funds ----------------------------------------------------------------------

app.get('/support', (_req: Request, res: Response) => {
  const recent = listPayments({})
    .filter((p) => p.status === 'validated')
    .slice(0, 20)
    .map((p) => ({ id: p.id, type: p.type, creatorId: p.creator_id, amountFcfa: p.amount_fcfa, method: p.method, createdAt: p.created_at }));
  res.json({
    creatorFund: { total: sumValidatedPayments('donation'), goal: sumCreatorGoals() },
    appFund: { total: sumValidatedPayments('support_app') },
    recent,
  });
});

// --- Wallet (creator) -----------------------------------------------------------------------

app.get('/wallet/me', requireAuth, (req: AuthRequest, res: Response) => {
  const creator = findCreatorByUserId(req.user!.id);
  if (!creator) {
    res.status(400).json({ error: 'no_creator_profile', message: 'Only creators have a wallet.' });
    return;
  }
  const owner = req.user!.id;
  res.json({
    balance: balanceForOwner(owner),
    totalEarned: totalCredits(owner),
    totalWithdrawn: totalDebits(owner),
    eligibility: creatorEligibility(creator),
    recent: ledgerForOwner(owner, 50).map((r) => ({
      id: r.id, kind: r.kind, amountFcfa: r.amount_fcfa, refType: r.ref_type, refId: r.ref_id, note: r.note, createdAt: r.created_at,
    })),
  });
});

/** Ask to withdraw to Wave / Orange Money / MTN MoMo / Moov Money. */
app.post('/wallet/withdraw', requireAuth, (req: AuthRequest, res: Response) => {
  const creator = findCreatorByUserId(req.user!.id);
  if (!creator) {
    res.status(400).json({ error: 'no_creator_profile', message: 'Only creators can withdraw.' });
    return;
  }
  const eligibility = creatorEligibility(creator);
  if (!eligibility.eligible) {
    const reasons: string[] = [];
    if (!eligibility.verified) reasons.push('account not verified');
    if (eligibility.videosPublished < ELIGIBILITY_MIN_VIDEOS) reasons.push(`${eligibility.videosPublished}/${ELIGIBILITY_MIN_VIDEOS} approved videos`);
    if (eligibility.followers < ELIGIBILITY_MIN_FOLLOWERS) reasons.push(`${eligibility.followers}/${ELIGIBILITY_MIN_FOLLOWERS} followers`);
    res.status(400).json({
      error: 'not_eligible',
      message: `Withdrawal needs a verified account, ${ELIGIBILITY_MIN_VIDEOS} approved videos and ${ELIGIBILITY_MIN_FOLLOWERS} followers. Missing: ${reasons.join(', ')}.`,
      eligibility,
      reasons,
    });
    return;
  }
  const { amount_fcfa, method, account_ref } = (req.body ?? {}) as Record<string, unknown>;
  if (typeof amount_fcfa !== 'number' || !Number.isInteger(amount_fcfa) || amount_fcfa <= 0) {
    res.status(400).json({ error: 'invalid_amount', message: 'Amount must be a positive integer (FCFA).' });
    return;
  }
  if (typeof method !== 'string' || !(WITHDRAWAL_METHODS as readonly string[]).includes(method)) {
    res.status(400).json({ error: 'invalid_method', message: `Method must be one of: ${WITHDRAWAL_METHODS.join(', ')}.` });
    return;
  }
  const balance = balanceForOwner(req.user!.id);
  if (amount_fcfa > balance) {
    res.status(400).json({ error: 'insufficient_balance', message: `Amount exceeds your balance (${balance} FCFA).`, balance });
    return;
  }
  const now = new Date().toISOString();
  const row = {
    id: crypto.randomUUID(),
    creator_id: creator.id,
    amount_fcfa,
    method,
    account_ref: typeof account_ref === 'string' ? account_ref : null,
    status: 'pending',
    created_at: now,
  };
  createWithdrawal(row);
  res.status(201).json(row);
});

// --- Messages ---------------------------------------------------------------------------------

app.get('/messages/conversations', requireAuth, (req: AuthRequest, res: Response) => {
  res.json(listConversations(req.user!.id));
});

app.get('/messages/:userId', requireAuth, (req: AuthRequest, res: Response) => {
  const other = findUserById(param(req, 'userId'));
  if (!other) {
    res.status(404).json({ error: 'not_found', message: 'User not found.' });
    return;
  }
  res.json(
    listMessagesBetween(req.user!.id, other.id).map((m) => ({ id: m.id, senderId: m.sender_id, receiverId: m.receiver_id, text: m.text, createdAt: m.created_at })),
  );
});

app.post('/messages', requireAuth, (req: AuthRequest, res: Response) => {
  const { receiver_id, text } = (req.body ?? {}) as { receiver_id?: unknown; text?: unknown };
  if (typeof receiver_id !== 'string' || !findUserById(receiver_id)) {
    res.status(404).json({ error: 'not_found', message: 'Receiver not found.' });
    return;
  }
  if (typeof text !== 'string' || !text.trim()) {
    res.status(400).json({ error: 'invalid_message', message: 'Message text is required.' });
    return;
  }
  const receiver = findUserById(receiver_id)!;
  // Blocked: the receiver blocked the sender.
  if (isBlocked(receiver_id, req.user!.id)) {
    res.status(403).json({ error: 'blocked', message: 'You cannot message this user.' });
    return;
  }
  const setting = receiver.allow_messages;
  if (setting === 'none') {
    res.status(403).json({ error: 'messages_closed', message: 'This user does not accept messages.' });
    return;
  }
  if (setting === 'followers') {
    const receiverCreator = findCreatorByUserId(receiver_id);
    if (!receiverCreator || !isFollowing(req.user!.id, receiverCreator.id)) {
      res.status(403).json({ error: 'messages_followers_only', message: 'This user only accepts messages from followers.' });
      return;
    }
  }
  const now = new Date().toISOString();
  const msg = { id: crypto.randomUUID(), sender_id: req.user!.id, receiver_id, text: text.trim(), created_at: now };
  createMessage(msg);
  res.status(201).json({ id: msg.id, senderId: msg.sender_id, receiverId: msg.receiver_id, text: msg.text, createdAt: now });
});

// --- Admin --------------------------------------------------------------------------------------

app.get('/admin/stats', requireAuth, requireAdmin, (_req: AuthRequest, res: Response) => {
  res.json({
    users: countUsers(),
    creators: countCreators(),
    pendingCreators: countPendingCreators(),
    pendingVideos: countPendingVideos(),
    pendingPayments: countPendingPayments(),
    pendingWithdrawals: countPendingWithdrawals(),
    totalRevenue: sumValidatedPayments(),
    platformBalance: balanceForOwner('platform'),
    totalWithdrawn: sumPaidWithdrawals(),
  });
});

app.get('/admin/creators', requireAuth, requireAdmin, (req: Request, res: Response) => {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  if (status === 'pending' || status === 'approved' || status === 'rejected') {
    res.json(listCreatorsByStatus(status).map((c) => toPublicCreator(c)));
    return;
  }
  res.json(listCreators(false).map((c) => toPublicCreator(c)));
});

app.post('/admin/creators/:id/approve', requireAuth, requireAdmin, (req: Request, res: Response) => {
  const creator = findCreatorById(param(req, 'id'));
  if (!creator) {
    res.status(404).json({ error: 'not_found', message: 'Creator not found.' });
    return;
  }
  updateCreator(creator.id, { approved: 1, verified: 1 });
  res.json(toPublicCreator(findCreatorById(creator.id)));
});

app.post('/admin/creators/:id/reject', requireAuth, requireAdmin, (req: Request, res: Response) => {
  const creator = findCreatorById(param(req, 'id'));
  if (!creator) {
    res.status(404).json({ error: 'not_found', message: 'Creator not found.' });
    return;
  }
  updateCreator(creator.id, { approved: -1, verified: 0 });
  res.json(toPublicCreator(findCreatorById(creator.id)));
});

app.get('/admin/videos', requireAuth, requireAdmin, (req: Request, res: Response) => {
  const status = typeof req.query.status === 'string' ? req.query.status : 'pending';
  if (status !== 'pending' && status !== 'approved' && status !== 'rejected') {
    res.status(400).json({ error: 'invalid_status', message: "Status must be 'pending', 'approved' or 'rejected'." });
    return;
  }
  res.json(listVideosByStatus(status).map(toPublicVideo));
});

app.post('/admin/videos/:id/approve', requireAuth, requireAdmin, (req: Request, res: Response) => {
  const video = findVideoById(param(req, 'id'));
  if (!video) {
    res.status(404).json({ error: 'not_found', message: 'Video not found.' });
    return;
  }
  updateVideoStatus(video.id, 'approved');
  res.json(toPublicVideo(findVideoWithMeta(video.id)!));
});

app.post('/admin/videos/:id/reject', requireAuth, requireAdmin, (req: Request, res: Response) => {
  const video = findVideoById(param(req, 'id'));
  if (!video) {
    res.status(404).json({ error: 'not_found', message: 'Video not found.' });
    return;
  }
  updateVideoStatus(video.id, 'rejected');
  res.json(toPublicVideo(findVideoWithMeta(video.id)!));
});

app.get('/admin/payments', requireAuth, requireAdmin, (req: Request, res: Response) => {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  res.json(listPayments({ status }));
});

function activateVipForPayment(payment: ReturnType<typeof findPaymentById> & { type: string; user_id: string; creator_id: string | null; amount_fcfa: number }): void {
  if (!payment.creator_id) return;
  const now = new Date();
  const days = payment.amount_fcfa === vipPrice('monthly') ? 30 : 7;
  const ends = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  const pending = findPendingSubscription(payment.user_id, payment.creator_id);
  if (pending) {
    updateSubscription(pending.id, { plan: payment.amount_fcfa === vipPrice('monthly') ? 'monthly' : 'weekly', status: 'active', started_at: now.toISOString(), ends_at: ends.toISOString() });
  } else {
    createSubscription({
      id: crypto.randomUUID(),
      user_id: payment.user_id,
      creator_id: payment.creator_id,
      plan: payment.amount_fcfa === vipPrice('monthly') ? 'monthly' : 'weekly',
      status: 'active',
      started_at: now.toISOString(),
      ends_at: ends.toISOString(),
      created_at: now.toISOString(),
    });
  }
  updateUser(payment.user_id, { plan: 'vip' });
}

/**
 * Admin validates a manual payment: the 20/80 split is applied
 * (support_app = 100% platform), and a VIP payment activates the
 * subscription (monthly = 30 days, weekly = 7 days from validation).
 */
app.post('/admin/payments/:id/validate', requireAuth, requireAdmin, (req: AuthRequest, res: Response) => {
  const payment = findPaymentById(param(req, 'id'));
  if (!payment) {
    res.status(404).json({ error: 'not_found', message: 'Payment not found.' });
    return;
  }
  if (payment.status !== 'pending') {
    res.status(409).json({ error: 'already_processed', message: `This payment is already ${payment.status}.` });
    return;
  }
  const now = new Date().toISOString();
  updatePayment(payment.id, { status: 'validated', validated_by: req.user!.id, validated_at: now });
  const creatorUserId =
    payment.type === 'support_app' || !payment.creator_id
      ? null
      : findCreatorById(payment.creator_id)?.user_id ?? null;
  const split = applySplit(payment.amount_fcfa, creatorUserId, payment.type, payment.id);
  if (payment.type === 'vip') {
    activateVipForPayment(payment);
  }
  res.json({ ...payment, status: 'validated', validatedBy: req.user!.id, validatedAt: now, split });
});

app.post('/admin/payments/:id/reject', requireAuth, requireAdmin, (req: AuthRequest, res: Response) => {
  const payment = findPaymentById(param(req, 'id'));
  if (!payment) {
    res.status(404).json({ error: 'not_found', message: 'Payment not found.' });
    return;
  }
  if (payment.status !== 'pending') {
    res.status(409).json({ error: 'already_processed', message: `This payment is already ${payment.status}.` });
    return;
  }
  updatePayment(payment.id, { status: 'rejected', validated_by: req.user!.id, validated_at: new Date().toISOString() });
  res.json({ ...payment, status: 'rejected' });
});

app.get('/admin/withdrawals', requireAuth, requireAdmin, (req: Request, res: Response) => {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  res.json(listWithdrawals({ status }));
});

app.post('/admin/withdrawals/:id/approve', requireAuth, requireAdmin, (req: Request, res: Response) => {
  const w = findWithdrawalById(param(req, 'id'));
  if (!w) {
    res.status(404).json({ error: 'not_found', message: 'Withdrawal not found.' });
    return;
  }
  if (w.status !== 'pending') {
    res.status(409).json({ error: 'already_processed', message: `This withdrawal is already ${w.status}.` });
    return;
  }
  updateWithdrawalStatus(w.id, 'approved');
  res.json({ ...w, status: 'approved' });
});

app.post('/admin/withdrawals/:id/reject', requireAuth, requireAdmin, (req: Request, res: Response) => {
  const w = findWithdrawalById(param(req, 'id'));
  if (!w) {
    res.status(404).json({ error: 'not_found', message: 'Withdrawal not found.' });
    return;
  }
  if (w.status !== 'pending') {
    res.status(409).json({ error: 'already_processed', message: `This withdrawal is already ${w.status}.` });
    return;
  }
  updateWithdrawalStatus(w.id, 'rejected');
  res.json({ ...w, status: 'rejected' });
});

app.post('/admin/withdrawals/:id/paid', requireAuth, requireAdmin, (req: Request, res: Response) => {
  const w = findWithdrawalById(param(req, 'id'));
  if (!w) {
    res.status(404).json({ error: 'not_found', message: 'Withdrawal not found.' });
    return;
  }
  if (w.status === 'paid' || w.status === 'rejected') {
    res.status(409).json({ error: 'already_processed', message: `This withdrawal is already ${w.status}.` });
    return;
  }
  const creator = findCreatorById(w.creator_id);
  updateWithdrawalStatus(w.id, 'paid');
  if (creator) {
    addLedger({
      id: `${w.id}-out`,
      owner: creator.user_id,
      kind: 'debit',
      amount_fcfa: w.amount_fcfa,
      ref_type: 'withdrawal',
      ref_id: w.id,
      note: `Retrait ${w.method} — ${w.account_ref ?? ''}`,
      created_at: new Date().toISOString(),
    });
  }
  res.json({ ...w, status: 'paid' });
});

app.get('/admin/settings', requireAuth, requireAdmin, (_req: AuthRequest, res: Response) => {
  res.json(allSettings());
});

app.put('/admin/settings', requireAuth, requireAdmin, (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  // Accept either { key, value } or a map { vip_monthly_price: 1000, ... }.
  if (typeof body.key === 'string') {
    if (body.value === undefined || (typeof body.value !== 'string' && typeof body.value !== 'number')) {
      res.status(400).json({ error: 'invalid_setting', message: 'value is required.' });
      return;
    }
    setSetting(body.key, String(body.value));
  } else {
    const allowed = ['vip_monthly_price', 'vip_weekly_price', 'commission_pct', 'trial_days'];
    let updated = 0;
    for (const [key, value] of Object.entries(body)) {
      if (!allowed.includes(key)) continue;
      if (typeof value !== 'string' && typeof value !== 'number') continue;
      setSetting(key, String(value));
      updated += 1;
    }
    if (updated === 0) {
      res.status(400).json({ error: 'invalid_setting', message: 'No known setting provided.' });
      return;
    }
  }
  res.json(allSettings());
});

app.post('/admin/announcements', requireAuth, requireAdmin, (req: Request, res: Response) => {
  const { title, body } = (req.body ?? {}) as { title?: unknown; body?: unknown };
  if (typeof title !== 'string' || !title.trim() || typeof body !== 'string' || !body.trim()) {
    res.status(400).json({ error: 'invalid_announcement', message: 'Title and body are required.' });
    return;
  }
  const now = new Date().toISOString();
  const row = { id: crypto.randomUUID(), title: title.trim(), body: body.trim(), created_at: now };
  createAnnouncement(row);
  res.status(201).json(row);
});

app.delete('/admin/announcements/:id', requireAuth, requireAdmin, (req: Request, res: Response) => {
  deleteAnnouncement(param(req, 'id'));
  res.json({ deleted: param(req, 'id') });
});

app.get('/admin/users', requireAuth, requireAdmin, (_req: AuthRequest, res: Response) => {
  res.json(listUsers().map((u) => toPublicUser(u)));
});

app.post('/admin/users/:id/ban', requireAuth, requireAdmin, (req: Request, res: Response) => {
  const user = findUserById(param(req, 'id'));
  if (!user) {
    res.status(404).json({ error: 'not_found', message: 'User not found.' });
    return;
  }
  updateUser(user.id, { banned: 1 });
  res.json({ ...toPublicUser({ ...user, banned: 1 }), banned: true });
});

app.post('/admin/users/:id/unban', requireAuth, requireAdmin, (req: Request, res: Response) => {
  const user = findUserById(param(req, 'id'));
  if (!user) {
    res.status(404).json({ error: 'not_found', message: 'User not found.' });
    return;
  }
  updateUser(user.id, { banned: 0 });
  res.json({ ...toPublicUser({ ...user, banned: 0 }), banned: false });
});

// --- 404 + errors ---------------------------------------------------------

app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: 'not_found', message: 'Unknown endpoint.' });
});

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  res.status(500).json({ error: 'internal_error', message: 'Something went wrong.' });
});

// --- Start ---------------------------------------------------------------

const PORT = Number(process.env.PORT || 4001);

async function main(): Promise<void> {
  await initDb();
  app.listen(PORT, () => {
    console.log(`AfroStream server listening on http://localhost:${PORT}`);
  });
}

main().catch((err: unknown) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
