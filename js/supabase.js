// Client Supabase + helpers partagés entre la page publique et l'admin
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY, BUCKET, CHANNEL, COIN_ICONS } from './config.js';

export const isConfigured =
  !SUPABASE_URL.includes('VOTRE-PROJET') && !SUPABASE_ANON_KEY.startsWith('VOTRE_');

/** Page admin (`<html data-page="admin">`) : seule page qui utilise la session de connexion. */
export const isAdminPage = document.documentElement.dataset.page === 'admin';

// La page publique est TOUJOURS anonyme : elle ignore la session admin enregistrée dans le navigateur
// (même domaine que /admin/). Sinon, un admin connecté verrait les indices cachés sur la page publique.
const clientOptions = isAdminPage
  ? {}
  : { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

export const supabase = isConfigured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, clientOptions) : null;

// ---------- Données ----------

export function publicUrl(path) {
  return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
}

export async function fetchPot() {
  const { data, error } = await supabase.from('settings').select('pot_pa').eq('id', 1).single();
  if (error) throw error;
  return data.pot_pa;
}

/**
 * Retourne les screens triés, chacun avec `views` (cadrages) triées par position.
 * Côté public, la RLS ne renvoie que les vues visibles.
 * Côté admin (connecté), toutes les vues sont renvoyées.
 */
export async function fetchScreens() {
  const { data, error } = await supabase
    .from('screens')
    .select(`id, position, solved, source_path,
      screen_views(id, position, visible, zoom, cx, cy, image_path,
        start_zoom, start_cx, start_cy, start_image_path)`)
    .order('position', { ascending: true });
  if (error) throw error;
  return data.map((s) => ({
    id: s.id,
    position: s.position,
    solved: s.solved,
    source_path: s.source_path,
    views: (s.screen_views || []).slice().sort((a, b) => a.position - b.position),
  }));
}

// ---------- Temps réel ----------

/**
 * S'abonne aux changements. `callback` est appelé (avec debounce) à chaque
 * modification : broadcast envoyé par l'admin + changements Postgres.
 */
export function onLiveUpdate(callback, delay = 250) {
  let timer = null;
  const trigger = () => {
    clearTimeout(timer);
    timer = setTimeout(callback, delay);
  };
  const channel = supabase
    .channel(CHANNEL)
    .on('broadcast', { event: 'refresh' }, trigger)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'settings' }, trigger)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'screens' }, trigger)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'screen_views' }, trigger)
    .subscribe();
  return channel;
}

export function broadcastRefresh(channel) {
  return channel.send({ type: 'broadcast', event: 'refresh', payload: { at: Date.now() } });
}

// ---------- Monnaie ----------

export function splitMoney(totalPa) {
  const safe = Math.max(0, Math.floor(totalPa));
  return { po: Math.floor(safe / 100), pa: safe % 100 };
}

function coinHTML(kind) {
  const label = kind === 'gold' ? 'PO' : 'PA';
  return `<img class="coin coin-${kind}" src="${COIN_ICONS[kind]}" alt="${label}" title="${label}">`;
}

/** Affiche un montant façon WoW : "9 [or] 50 [argent]" */
export function moneyHTML(totalPa, { hideZeroGold = false } = {}) {
  const { po, pa } = splitMoney(totalPa);
  const parts = [];
  if (!(hideZeroGold && po === 0)) {
    parts.push(`<span class="money-part"><span class="money-value">${po}</span>${coinHTML('gold')}</span>`);
  }
  parts.push(`<span class="money-part"><span class="money-value">${pa}</span>${coinHTML('silver')}</span>`);
  return `<span class="money">${parts.join('')}</span>`;
}

// ---------- Divers ----------

export const SOLVED_MARK_SVG = `
<svg class="solved-mark" viewBox="0 0 100 100" aria-hidden="true">
  <defs>
    <linearGradient id="solvedGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff6c2"/>
      <stop offset="0.45" stop-color="#ffd100"/>
      <stop offset="1" stop-color="#a8740a"/>
    </linearGradient>
  </defs>
  <path d="M16 54 L40 76 L86 22" fill="none" stroke="#1d1103" stroke-width="20" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M16 54 L40 76 L86 22" fill="none" stroke="url(#solvedGrad)" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

export function showConfigWarning(container) {
  container.innerHTML = `
    <div class="config-warning">
      <strong>Configuration manquante</strong><br>
      Renseigne <code>SUPABASE_URL</code> et <code>SUPABASE_ANON_KEY</code> dans <code>js/config.js</code>
      (voir CLAUDE.md).
    </div>`;
}
