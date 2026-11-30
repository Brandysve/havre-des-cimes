// Page publique : cagnotte + galerie + visionneuse
import {
  supabase, isConfigured, fetchPot, fetchScreens, publicUrl,
  moneyHTML, onLiveUpdate, SOLVED_MARK_SVG, showConfigWarning,
} from './supabase.js';
import { HINT_COST_PA, FALLBACK_POLL_MS } from './config.js';

const potEl = document.getElementById('pot-amount');
const potNoteEl = document.getElementById('pot-note');
const galleryEl = document.getElementById('gallery');
const lightboxEl = document.getElementById('lightbox');
const lbTitleEl = document.getElementById('lightbox-title');
const lbImageEl = document.getElementById('lightbox-image');
const lbHintsEl = document.getElementById('lightbox-hints');

let screens = [];
let currentPot = null;
let openScreenId = null;
let activeImageId = null;

// ---------- Cagnotte ----------

function renderPot(pa) {
  potEl.innerHTML = moneyHTML(pa);
  potEl.classList.toggle('is-empty', pa <= 0);
  if (currentPot !== null && pa !== currentPot) {
    potEl.classList.remove('is-changed');
    void potEl.offsetWidth; // relance l'animation
    potEl.classList.add('is-changed');
  }
  currentPot = pa;
  potNoteEl.innerHTML = pa > 0
    ? `Un indice coûte ${moneyHTML(HINT_COST_PA, { hideZeroGold: true })}`
    : 'La cagnotte est vide : plus aucun indice disponible !';
}

// ---------- Galerie ----------

function visibleScreens() {
  return screens.filter((s) => s.views.length > 0);
}

function renderGallery() {
  const list = visibleScreens();
  if (!list.length) {
    galleryEl.innerHTML = '<p class="gallery-empty">Les screenshots arrivent bientôt&hellip;</p>';
    return;
  }
  galleryEl.innerHTML = '';
  list.forEach((s, i) => {
    const hints = s.views.length - 1;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'thumb' + (s.solved ? ' is-solved' : '');
    btn.setAttribute('aria-label', `Screenshot ${i + 1}${s.solved ? ' (résolu)' : ''}`);
    btn.innerHTML = `
      <img src="${publicUrl(s.views[0].image_path)}" alt="" loading="lazy">
      <span class="thumb-number">${i + 1}</span>
      ${hints > 0 ? `<span class="thumb-badge">${hints} indice${hints > 1 ? 's' : ''}</span>` : ''}
      ${s.solved ? SOLVED_MARK_SVG : ''}`;
    btn.addEventListener('click', () => openLightbox(s.id));
    galleryEl.appendChild(btn);
  });
}

// ---------- Visionneuse ----------

function openLightbox(screenId) {
  openScreenId = screenId;
  activeImageId = null;
  lightboxEl.hidden = false;
  document.body.classList.add('no-scroll');
  renderLightbox();
}

function closeLightbox() {
  openScreenId = null;
  lightboxEl.hidden = true;
  document.body.classList.remove('no-scroll');
}

function renderLightbox() {
  if (!openScreenId) return;
  const list = visibleScreens();
  const index = list.findIndex((s) => s.id === openScreenId);
  if (index === -1) { closeLightbox(); return; }
  const screen = list[index];

  if (!screen.views.some((v) => v.id === activeImageId)) {
    activeImageId = screen.views[0].id;
  }
  const active = screen.views.find((v) => v.id === activeImageId);

  lbTitleEl.innerHTML = `Screenshot n°${index + 1}${screen.solved ? ' <span class="solved-tag">Résolu</span>' : ''}`;
  lbImageEl.src = publicUrl(active.image_path);

  lbHintsEl.innerHTML = '';
  screen.views.forEach((img, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'hint' + (img.id === activeImageId ? ' is-active' : '');
    b.innerHTML = `<img src="${publicUrl(img.image_path)}" alt="" loading="lazy">
      <span class="hint-label">${i === 0 ? 'Screenshot' : `Indice ${i}`}</span>`;
    b.addEventListener('click', () => { activeImageId = img.id; renderLightbox(); });
    lbHintsEl.appendChild(b);
  });
  if (screen.views.length === 1) {
    const p = document.createElement('p');
    p.className = 'hint-empty';
    p.textContent = 'Aucun indice révélé pour l’instant.';
    lbHintsEl.appendChild(p);
  }
}

lightboxEl.addEventListener('click', (e) => {
  if (e.target.closest('[data-close]')) closeLightbox();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && openScreenId) closeLightbox();
});

// ---------- Chargement ----------

async function refreshAll() {
  try {
    const [pot, list] = await Promise.all([fetchPot(), fetchScreens()]);
    // Sécurité supplémentaire : la RLS filtre déjà les vues cachées pour les anonymes.
    screens = list.map((s) => ({ ...s, views: s.views.filter((v) => v.visible) }));
    renderPot(pot);
    renderGallery();
    renderLightbox();
  } catch (err) {
    console.error('Erreur de chargement', err);
  }
}

if (!isConfigured) {
  showConfigWarning(galleryEl);
  potEl.textContent = '—';
} else {
  refreshAll();
  onLiveUpdate(refreshAll);
  setInterval(refreshAll, FALLBACK_POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshAll();
  });
}

// Accès pratique pour déboguer dans la console du navigateur
window.__havre = { supabase };
