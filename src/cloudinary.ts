import { v2 as cloudinary, type UploadApiResponse } from 'cloudinary';

/**
 * AfroStream — stockage vidéo sur Cloudinary (offre gratuite).
 *
 * Pourquoi Cloudinary et pas le serveur lui-même : le plan gratuit Render
 * n'a PAS de disque persistant — un fichier envoyé sur le serveur serait
 * perdu au premier redémarrage. Les vidéos vivent donc chez Cloudinary
 * (hébergement + streaming + miniatures automatiques), et le serveur ne
 * garde que les adresses (URL de lecture, miniature, durée, format).
 *
 * Offre gratuite Cloudinary (vérifiée 2026-12-08) : 25 crédits par mois
 * (1 crédit = 1 Go de stockage OU 1 Go de bande passante vidéo OU
 * 1 000 transformations), sans carte bancaire. Vidéo maximum : 100 Mo
 * par fichier. Au-delà, Cloudinary demande de passer à une offre payante.
 *
 * Les clés ne sont JAMAIS dans le code ni dans l'application : elles sont
 * lues dans les variables d'environnement du serveur
 * (CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET).
 * L'envoi est signé côté serveur : le téléphone ne voit jamais les clés.
 *
 * MODE DÉMO (développement local seulement) : si CLOUDINARY_MOCK=true,
 * aucun envoi réel n'a lieu — la fonction renvoie des adresses fictives
 * clairement marquées, pour tester le circuit complet (envoi → ligne
 * « en attente » → approbation admin → accueil) sans compte Cloudinary.
 * Ne JAMAIS activer ce mode sur Render.
 */

export type CloudinaryVideoResult = {
  publicId: string;
  secureUrl: string;
  thumbnailUrl: string;
  durationSec: number;
  width: number | null;
  height: number | null;
};

export function cloudinaryMockEnabled(): boolean {
  return process.env.CLOUDINARY_MOCK === 'true';
}

export function cloudinaryConfigured(): boolean {
  return Boolean(
    process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET,
  );
}

function configure(): void {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
    secure: true,
  });
}

/** Miniature JPG d'une vidéo Cloudinary : image à 2 s, largeur 640 px. */
export function cloudinaryThumbnailUrl(publicId: string): string {
  configure();
  return cloudinary.url(publicId, {
    resource_type: 'video',
    format: 'jpg',
    transformation: [{ width: 640, crop: 'scale' }, { start_offset: '2s' }],
  });
}

/** '9:16' quand la vidéo est plus haute que large, sinon '16:9'. */
export function formatFromDimensions(width: number | null, height: number | null): '16:9' | '9:16' | null {
  if (!width || !height) return null;
  return height > width ? '9:16' : '16:9';
}

/**
 * Envoie un fichier vidéo (chemin local) vers Cloudinary, par morceaux
 * de 6 Mo — indispensable pour les grosses vidéos sur une connexion lente.
 * Renvoie l'adresse de lecture, la miniature, la durée et les dimensions.
 */
export async function uploadVideoToCloudinary(
  filePath: string,
  publicId: string,
): Promise<CloudinaryVideoResult> {
  if (cloudinaryMockEnabled()) {
    console.warn('[cloudinary] MODE DÉMO — aucune vidéo n’est réellement envoyée (CLOUDINARY_MOCK=true).');
    return {
      publicId,
      secureUrl: `https://mock.cloudinary.local/afrostream/${publicId}.mp4`,
      thumbnailUrl: `https://mock.cloudinary.local/afrostream/${publicId}.jpg`,
      durationSec: 0,
      width: null,
      height: null,
    };
  }
  configure();
  // upload_large returns a stream when called with a callback; without a
  // callback it resolves with the upload response.
  const res = (await cloudinary.uploader.upload_large(filePath, {
    resource_type: 'video',
    folder: 'afrostream',
    public_id: publicId,
    chunk_size: 6_000_000,
    overwrite: false,
  })) as UploadApiResponse;
  return {
    publicId: res.public_id,
    secureUrl: res.secure_url,
    thumbnailUrl: cloudinaryThumbnailUrl(res.public_id),
    durationSec: typeof res.duration === 'number' ? Math.round(res.duration) : 0,
    width: typeof res.width === 'number' ? res.width : null,
    height: typeof res.height === 'number' ? res.height : null,
  };
}
