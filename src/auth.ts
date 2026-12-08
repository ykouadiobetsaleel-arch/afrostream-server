import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { NextFunction, Request, Response } from 'express';
import { findUserById, hasActiveVip, type UserRow } from './db.js';

/**
 * Auth: passwords are hashed with bcrypt (never stored in clear text).
 * Sessions are JWTs, signed with JWT_SECRET — read ONLY from the
 * environment. The server refuses to start without it.
 */

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  throw new Error('Missing JWT_SECRET environment variable. Copy .env.example to .env and set a long random secret.');
}

export type PublicUser = {
  id: string;
  email: string;
  name: string | null;
  plan: string;
  phone: string | null;
  bio: string | null;
  avatarUrl: string | null;
  isAdmin: boolean;
  isPrivate: boolean;
  allowMessages: string;
  allowComments: string;
  notifications: boolean;
  trialUsed: boolean;
  vipActive: boolean;
  createdAt: string;
};

export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    plan: row.plan,
    phone: row.phone,
    bio: row.bio,
    avatarUrl: row.avatar_url,
    isAdmin: row.is_admin === 1,
    isPrivate: row.is_private === 1,
    allowMessages: row.allow_messages,
    allowComments: row.allow_comments,
    notifications: row.notifications === 1,
    trialUsed: row.trial_used === 1,
    vipActive: hasActiveVip(row.id),
    createdAt: row.created_at,
  };
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export async function checkPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function signToken(userId: string): string {
  return jwt.sign({ sub: userId }, JWT_SECRET as string, { expiresIn: '30d' });
}

/** Verify a JWT and return the user id, or null when it is missing/invalid/expired. */
export function verifyToken(token: string): string | null {
  try {
    const payload = jwt.verify(token, JWT_SECRET as string) as { sub?: unknown };
    return typeof payload.sub === 'string' ? payload.sub : null;
  } catch {
    return null;
  }
}

export type AuthRequest = Request & { user?: UserRow };

/** Require a valid `Authorization: Bearer <token>` header. Banned users are refused (403). */
export function requireAuth(req: AuthRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'missing_token', message: 'Authorization: Bearer <token> required.' });
    return;
  }
  const token = header.slice('Bearer '.length);
  const userId = verifyToken(token);
  if (!userId) {
    res.status(401).json({ error: 'invalid_token', message: 'Token is invalid or expired.' });
    return;
  }
  const user = findUserById(userId);
  if (!user) {
    res.status(401).json({ error: 'unknown_user', message: 'Token is valid but the user no longer exists.' });
    return;
  }
  if (user.banned === 1) {
    res.status(403).json({ error: 'banned', message: 'This account has been banned.' });
    return;
  }
  req.user = user;
  next();
}

/** Require an authenticated admin (the platform owner). Use after requireAuth. */
export function requireAdmin(req: AuthRequest, res: Response, next: NextFunction): void {
  if (!req.user || req.user.is_admin !== 1) {
    res.status(403).json({ error: 'forbidden', message: 'Admin access only.' });
    return;
  }
  next();
}
