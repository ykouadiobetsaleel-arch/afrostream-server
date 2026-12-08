import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { countUsers, createCreator, createUser, addFollow, addLike, createVideo } from './db.js';

/**
 * Seed data — runs once, inside initDb, only when the users table is empty.
 * Local test content only. The series titles below are content titles
 * (required seed data); the platform itself is never branded with a
 * creator's name.
 *
 * Seed accounts (LOCAL TEST ONLY — change before any real launch):
 *  - owner@afrostream.local / Admin1234 — platform owner (admin)
 *  - betsaleel@afrostream.local / Createur1234 — creator "Betsaleel"
 *  - cinova@afrostream.local / Createur1234 — creator "CINOVA TV"
 *  - awa@afrostream.local / Createur1234 — creator "Awa Cuisine"
 */

type SeedCreator = {
  email: string;
  name: string;
  displayName: string;
  bio: string;
  goal: number;
  featured: boolean;
  videos: Array<{ title: string; access: 'free' | 'vip' | 'premiere'; format: '16:9' | '9:16'; featured?: boolean; views: number }>;
};

const SEED_CREATORS: SeedCreator[] = [
  {
    email: 'betsaleel@afrostream.local',
    name: 'Betsaleel',
    displayName: 'Betsaleel',
    bio: 'Séries et histoires africaines qui annoncent l’Évangile.',
    goal: 100000,
    featured: true,
    videos: [
      { title: 'Les Aventures de Betsaleel — Intro', access: 'free', format: '16:9', featured: true, views: 320 },
      { title: 'Épisode 1 — L’arrivée à Kirika', access: 'free', format: '16:9', featured: true, views: 280 },
      { title: 'Épisode 2 — Le secret du village', access: 'vip', format: '16:9', views: 150 },
      { title: 'Épisode 3 — Le grand fétiche', access: 'premiere', format: '16:9', views: 95 },
    ],
  },
  {
    email: 'cinova@afrostream.local',
    name: 'CINOVA TV',
    displayName: 'CINOVA TV',
    bio: 'Vidéos drôles africaines — humour ivoirien, 100% bonne humeur.',
    goal: 50000,
    featured: false,
    videos: [
      { title: 'L’offrande', access: 'free', format: '9:16', views: 210 },
      { title: 'Le gbaka', access: 'free', format: '9:16', views: 180 },
      { title: 'Qui est chrétien ici ?', access: 'vip', format: '9:16', views: 120 },
    ],
  },
  {
    email: 'awa@afrostream.local',
    name: 'Awa Cuisine',
    displayName: 'Awa Cuisine',
    bio: 'Recettes africaines, saveurs de Côte d’Ivoire.',
    goal: 50000,
    featured: false,
    videos: [
      { title: 'Attiéké poisson braisé', access: 'free', format: '16:9', views: 140 },
      { title: 'Sauce graine', access: 'free', format: '16:9', views: 110 },
    ],
  },
];

export async function seedIfEmpty(): Promise<void> {
  if (countUsers() !== 0) return;

  const now = new Date().toISOString();
  const ownerHash = await bcrypt.hash('Admin1234', 10);
  const creatorHash = await bcrypt.hash('Createur1234', 10);

  const ownerId = crypto.randomUUID();
  createUser({
    id: ownerId,
    email: 'owner@afrostream.local',
    name: 'Fondateur',
    password_hash: ownerHash,
    plan: 'free',
    phone: null,
    bio: null,
    avatar_url: null,
    is_admin: 1,
    is_private: 0,
    allow_messages: 'everyone',
    allow_comments: 'everyone',
    notifications: 1,
    trial_used: 0,
    banned: 0,
    created_at: now,
  });

  const creatorIds: string[] = [];
  const creatorUserIds: string[] = [];
  const videoIds: string[] = [];

  for (const c of SEED_CREATORS) {
    const userId = crypto.randomUUID();
    createUser({
      id: userId,
      email: c.email,
      name: c.name,
      password_hash: creatorHash,
      plan: 'free',
      phone: null,
      bio: c.bio,
      avatar_url: null,
      is_admin: 0,
      is_private: 0,
      allow_messages: 'everyone',
      allow_comments: 'everyone',
      notifications: 1,
      trial_used: 0,
      banned: 0,
      created_at: now,
    });
    const creatorId = crypto.randomUUID();
    createCreator({
      id: creatorId,
      user_id: userId,
      display_name: c.displayName,
      bio: c.bio,
      photo_url: null,
      verified: 1,
      approved: 1,
      goal_amount: c.goal,
      is_featured: c.featured ? 1 : 0,
      created_at: now,
    });
    creatorIds.push(creatorId);
    creatorUserIds.push(userId);
    for (const v of c.videos) {
      const videoId = crypto.randomUUID();
      createVideo({
        id: videoId,
        creator_id: creatorId,
        title: v.title,
        description: '',
        format: v.format,
        access: v.access,
        status: 'approved',
        poster_url: null,
        video_url: null,
        cloudinary_public_id: null,
        duration_sec: 0,
        views: v.views,
        shares: 0,
        is_featured: v.featured ? 1 : 0,
        created_at: now,
      });
      videoIds.push(videoId);
    }
  }

  // A few follows / likes so counts are not zero.
  const allUserIds = [ownerId, ...creatorUserIds];
  for (const userId of allUserIds) {
    for (const creatorId of creatorIds) {
      // Each seed user follows every creator except their own profile.
      const ownCreator = creatorUserIds.indexOf(userId);
      if (ownCreator >= 0 && creatorIds[ownCreator] === creatorId) continue;
      addFollow(userId, creatorId);
    }
  }
  for (const userId of allUserIds) {
    for (const videoId of videoIds.slice(0, 5)) {
      addLike(userId, videoId);
    }
  }
}
