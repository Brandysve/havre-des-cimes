// =============================================================
// Configuration — à remplir avec les valeurs de TON projet Supabase
// (Dashboard Supabase > Project Settings > API)
// La clé "anon" / "publishable" est PUBLIQUE par design : la sécurité
// repose sur les règles RLS définies dans supabase/schema.sql.
// =============================================================

export const SUPABASE_URL = 'https://ivtqmgirbkqggbbjijxe.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_irXkDQMdnPx9zdL8FB7TGg_K3KA6joR';

// Buckets Supabase Storage
export const BUCKET = 'screens';         // PUBLIC : images recadrées vues par les joueurs
export const SOURCE_BUCKET = 'sources';  // PRIVÉ : images originales (jamais visibles des joueurs)

// Canal temps réel partagé entre la page publique et l'admin
export const CHANNEL = 'havre-des-cimes-event';

// Monnaie (tout est stocké en PA : 1 PO = 100 PA)
export const POT_INITIAL_PA = 1000; // 10 PO
export const HINT_COST_PA = 50;

// Cadrage : taille des images générées pour les joueurs (format 16:9) et zoom maximum
export const RENDER_WIDTH = 1920;
export const RENDER_HEIGHT = 1080;
export const MAX_ZOOM = 30;

// Icônes de pièces World of Warcraft (hotlink Wowhead).
// Si elles ne chargent pas, une pièce dessinée en CSS prend le relais.
// Tu peux aussi les télécharger dans /assets et mettre './assets/money-gold.png'.
export const COIN_ICONS = {
  gold: 'https://wow.zamimg.com/images/icons/money-gold.png',
  silver: 'https://wow.zamimg.com/images/icons/money-silver.png',
};

// Polling de secours (ms) si le temps réel décroche
export const FALLBACK_POLL_MS = 30000;
