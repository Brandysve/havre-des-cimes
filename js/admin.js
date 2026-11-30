// Espace admin : connexion, cagnotte, screenshots, cadrages (zoom) et réinitialisation
import {
  supabase, isConfigured, fetchPot, fetchScreens, publicUrl, moneyHTML,
  onLiveUpdate, broadcastRefresh, SOLVED_MARK_SVG, showConfigWarning,
} from './supabase.js';
import { BUCKET, SOURCE_BUCKET, POT_INITIAL_PA, MAX_ZOOM } from './config.js';
import { viewGeometry, placeImage, renderViewBlob, clamp } from './crop.js';

const $ = (id) => document.getElementById(id);
const loginEl = $('login');
const dashboardEl = $('dashboard');
const potEl = $('pot-amount');
const galleryEl = $('admin-gallery');
const editorEl = $('editor');
const editorContentEl = $('editor-content');
const cropperEl = $('cropper');
const busyEl = $('busy');
const toastEl = $('toast');

let screens = [];
let editingId = null;
let channel = null;
let started = false;

// ---------- Utilitaires UI ----------

function toast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.className = 'toast is-visible' + (isError ? ' is-error' : '');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { toastEl.className = 'toast'; }, 3200);
}

/** Exécute une action admin avec indicateur, rechargement et broadcast. Renvoie le résultat de l'action. */
async function run(action, successMessage) {
  busyEl.hidden = false;
  try {
    const result = await action();
    await refreshAll();
    if (channel) await broadcastRefresh(channel);
    if (successMessage) toast(successMessage);
    return result;
  } catch (err) {
    console.error(err);
    toast(err.message || 'Une erreur est survenue', true);
    return undefined;
  } finally {
    busyEl.hidden = true;
  }
}

function check(result) {
  if (result.error) throw result.error;
  return result.data;
}

const findScreen = (id) => screens.find((s) => s.id === id);

// ---------- Fichiers ----------

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image illisible'));
    img.src = src;
  });
}

/** Prépare l'image source : garde l'original si raisonnable, sinon WebP max 4096 px */
async function prepareSource(file) {
  const bitmap = await createImageBitmap(file);
  const MAX = 4096;
  const isWebFormat = /^image\/(png|jpeg|webp)$/.test(file.type);
  if (isWebFormat && file.size <= 10 * 1024 * 1024 && Math.max(bitmap.width, bitmap.height) <= MAX) {
    const ext = file.type === 'image/jpeg' ? 'jpg' : file.type.split('/')[1];
    return { blob: file, type: file.type, ext };
  }
  const scale = Math.min(1, MAX / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.92));
  return { blob, type: blob.type, ext: blob.type === 'image/webp' ? 'webp' : 'png' };
}

// Les sources sont dans un bucket privé : on les télécharge (avec la session admin) et on les garde en cache
const sourceCache = new Map();

async function loadSource(screen) {
  if (!sourceCache.has(screen.source_path)) {
    const blob = check(await supabase.storage.from(SOURCE_BUCKET).download(screen.source_path));
    sourceCache.set(screen.source_path, loadImage(URL.createObjectURL(blob)));
  }
  return sourceCache.get(screen.source_path);
}

/** Génère l'image recadrée et l'envoie dans le bucket public. Renvoie son chemin. */
async function uploadRender(screenId, img, view) {
  const blob = await renderViewBlob(img, view);
  const ext = blob.type === 'image/webp' ? 'webp' : 'png';
  const path = `${screenId}/${crypto.randomUUID()}.${ext}`;
  check(await supabase.storage.from(BUCKET).upload(path, blob, { contentType: blob.type }));
  return path;
}

async function removeFiles(bucket, paths) {
  const unique = [...new Set(paths.filter(Boolean))];
  if (!unique.length) return;
  check(await supabase.storage.from(bucket).remove(unique));
}

// ---------- Opérations : screens ----------

async function createScreen(file) {
  const nextPos = screens.reduce((m, s) => Math.max(m, s.position), -1) + 1;
  const id = crypto.randomUUID();
  const source = await prepareSource(file);
  const sourcePath = `${id}/source.${source.ext}`;
  check(await supabase.storage.from(SOURCE_BUCKET).upload(sourcePath, source.blob, { contentType: source.type }));
  sourceCache.set(sourcePath, loadImage(URL.createObjectURL(source.blob)));
  check(await supabase.from('screens').insert({ id, position: nextPos, source_path: sourcePath }));

  // Vignette par défaut : image entière (zoom 1), à recadrer ensuite
  const img = await sourceCache.get(sourcePath);
  const view = { zoom: 1, cx: 0.5, cy: 0.5 };
  const path = await uploadRender(id, img, view);
  const created = check(await supabase.from('screen_views').insert({
    screen_id: id, position: 0, visible: true,
    zoom: view.zoom, cx: view.cx, cy: view.cy, image_path: path,
    start_zoom: view.zoom, start_cx: view.cx, start_cy: view.cy, start_image_path: path,
  }).select('id').single());
  return { screenId: id, viewId: created.id };
}

async function normalizeScreens(ordered) {
  for (let i = 0; i < ordered.length; i++) {
    if (ordered[i].position !== i) {
      check(await supabase.from('screens').update({ position: i }).eq('id', ordered[i].id));
    }
  }
}

async function moveScreen(index, direction) {
  const list = screens.slice();
  const target = index + direction;
  if (target < 0 || target >= list.length) return;
  [list[index], list[target]] = [list[target], list[index]];
  await normalizeScreens(list);
}

async function deleteScreen(screen) {
  await removeFiles(BUCKET, screen.views.flatMap((v) => [v.image_path, v.start_image_path]));
  await removeFiles(SOURCE_BUCKET, [screen.source_path]);
  check(await supabase.from('screens').delete().eq('id', screen.id)); // cascade sur les vues
  sourceCache.delete(screen.source_path);
  await normalizeScreens(screens.filter((s) => s.id !== screen.id));
}

// ---------- Opérations : vues (cadrages) ----------

/** Réécrit les positions 0..n et force la vignette (position 0) visible */
async function normalizeViews(ordered) {
  for (let i = 0; i < ordered.length; i++) {
    const v = ordered[i];
    const patch = {};
    if (v.position !== i) patch.position = i;
    if (i === 0 && !v.visible) patch.visible = true;
    if (Object.keys(patch).length) {
      check(await supabase.from('screen_views').update(patch).eq('id', v.id));
    }
  }
}

async function moveView(screen, index, direction) {
  const list = screen.views.slice();
  const target = index + direction;
  if (target < 0 || target >= list.length) return;
  [list[index], list[target]] = [list[target], list[index]];
  await normalizeViews(list);
}

async function deleteView(screen, view) {
  await removeFiles(BUCKET, [view.image_path, view.start_image_path]);
  check(await supabase.from('screen_views').delete().eq('id', view.id));
  await normalizeViews(screen.views.filter((v) => v.id !== view.id));
}

/** Applique un cadrage comme cadrage ACTUEL (vu par les joueurs si la vue est visible) */
async function applyView(screen, view, crop) {
  const img = await loadSource(screen);
  const path = await uploadRender(screen.id, img, crop);
  check(await supabase.from('screen_views')
    .update({ zoom: crop.zoom, cx: crop.cx, cy: crop.cy, image_path: path })
    .eq('id', view.id));
  if (view.image_path !== view.start_image_path) await removeFiles(BUCKET, [view.image_path]);
}

/** Définit un cadrage comme cadrage DE DÉPART (et actuel) */
async function setStartView(screen, view, crop) {
  const img = await loadSource(screen);
  const path = await uploadRender(screen.id, img, crop);
  check(await supabase.from('screen_views').update({
    zoom: crop.zoom, cx: crop.cx, cy: crop.cy, image_path: path,
    start_zoom: crop.zoom, start_cx: crop.cx, start_cy: crop.cy, start_image_path: path,
  }).eq('id', view.id));
  await removeFiles(BUCKET, [view.image_path, view.start_image_path]);
}

/** Remet une vue à son cadrage de départ (sans regénérer d'image) */
async function restoreStartView(view) {
  check(await supabase.from('screen_views').update({
    zoom: view.start_zoom, cx: view.start_cx, cy: view.start_cy, image_path: view.start_image_path,
  }).eq('id', view.id));
  if (view.image_path !== view.start_image_path) await removeFiles(BUCKET, [view.image_path]);
}

/** Crée un nouvel indice (caché) à partir d'un cadrage */
async function createHintView(screen, crop) {
  const img = await loadSource(screen);
  const path = await uploadRender(screen.id, img, crop);
  check(await supabase.from('screen_views').insert({
    screen_id: screen.id, position: screen.views.length, visible: false,
    zoom: crop.zoom, cx: crop.cx, cy: crop.cy, image_path: path,
    start_zoom: crop.zoom, start_cx: crop.cx, start_cy: crop.cy, start_image_path: path,
  }));
}

// ---------- Réinitialisation de l'évènement ----------

async function resetEvent(resetPot) {
  const orphans = screens.flatMap((s) => s.views
    .filter((v) => v.image_path !== v.start_image_path)
    .map((v) => v.image_path));
  check(await supabase.rpc('reset_event'));
  if (resetPot) check(await supabase.rpc('set_pot', { value: POT_INITIAL_PA }));
  await removeFiles(BUCKET, orphans);
}

$('reset-event').addEventListener('click', () => {
  const resetPot = $('reset-pot').checked;
  const message = 'Réinitialiser l’évènement ?\n\n'
    + '• Aucun screenshot ne sera plus marqué comme résolu\n'
    + '• Tous les indices seront cachés (sauf les vignettes)\n'
    + '• Toutes les images reviendront à leur cadrage de départ'
    + (resetPot ? '\n• La cagnotte repassera à 10 PO' : '');
  if (confirm(message)) run(() => resetEvent(resetPot), 'Évènement réinitialisé');
});

// ---------- Cagnotte ----------

document.querySelectorAll('[data-delta]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const delta = Number(btn.dataset.delta);
    run(async () => check(await supabase.rpc('adjust_pot', { delta })), 'Cagnotte mise à jour');
  });
});

$('pot-set-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  const value = Math.max(0, Number(form.get('po') || 0)) * 100
    + Math.min(99, Math.max(0, Number(form.get('pa') || 0)));
  run(async () => check(await supabase.rpc('set_pot', { value })), 'Cagnotte définie');
});

$('pot-reset').addEventListener('click', () => {
  if (confirm('Remettre la cagnotte à 10 PO ?')) {
    run(async () => check(await supabase.rpc('set_pot', { value: POT_INITIAL_PA })), 'Cagnotte réinitialisée');
  }
});

// ---------- Rendu : galerie admin ----------

function renderGallery() {
  galleryEl.innerHTML = '';
  if (!screens.length) {
    galleryEl.innerHTML = '<p class="gallery-empty">Aucun screenshot pour l’instant. Ajoute le premier !</p>';
    return;
  }
  screens.forEach((s, i) => {
    const hintCount = Math.max(0, s.views.length - 1);
    const shown = s.views.slice(1).filter((v) => v.visible).length;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'thumb' + (s.solved ? ' is-solved' : '');
    btn.innerHTML = `
      ${s.views[0] ? `<img src="${publicUrl(s.views[0].image_path)}" alt="" loading="lazy">` : '<span class="thumb-missing">Sans image</span>'}
      <span class="thumb-number">${i + 1}</span>
      <span class="thumb-badge">${hintCount ? `${shown}/${hintCount} indice${hintCount > 1 ? 's' : ''} visible${shown > 1 ? 's' : ''}` : 'Aucun indice'}</span>
      ${s.solved ? SOLVED_MARK_SVG : ''}`;
    btn.addEventListener('click', () => openEditor(s.id));
    galleryEl.appendChild(btn);
  });
}

// ---------- Rendu : éditeur d'un screenshot ----------

function openEditor(id) {
  editingId = id;
  editorEl.hidden = false;
  document.body.classList.add('no-scroll');
  renderEditor();
}

function closeEditor() {
  editingId = null;
  editorEl.hidden = true;
  document.body.classList.remove('no-scroll');
}

editorEl.addEventListener('click', (e) => {
  if (e.target.closest('[data-close]')) closeEditor();
});

const zoomLabel = (z) => `×${z.toFixed(1)}`;

function renderEditor() {
  if (!editingId) return;
  const index = screens.findIndex((s) => s.id === editingId);
  if (index === -1) { closeEditor(); return; }
  const screen = screens[index];

  editorContentEl.innerHTML = `
    <div class="editor-head">
      <h2>Screenshot n°${index + 1}</h2>
      <label class="switch">
        <input type="checkbox" id="ed-solved" ${screen.solved ? 'checked' : ''}>
        <span class="switch-track"></span>
        <span>Résolu</span>
      </label>
      <div class="editor-tools">
        <button type="button" class="btn" id="ed-left" ${index === 0 ? 'disabled' : ''}>&larr; Déplacer</button>
        <button type="button" class="btn" id="ed-right" ${index === screens.length - 1 ? 'disabled' : ''}>Déplacer &rarr;</button>
        <button type="button" class="btn btn-danger" id="ed-delete">Supprimer le screenshot</button>
      </div>
    </div>
    <div class="editor-images" id="ed-views"></div>
    <button type="button" class="btn btn-primary" id="ed-add-hint">+ Nouvel indice (à partir de l'image)</button>`;

  const listEl = $('ed-views');
  screen.views.forEach((view, i) => {
    const modified = view.image_path !== view.start_image_path;
    const row = document.createElement('div');
    row.className = 'editor-image' + (view.visible ? '' : ' is-hidden');
    row.innerHTML = `
      <a href="${publicUrl(view.image_path)}" target="_blank" rel="noopener" class="editor-preview">
        <img src="${publicUrl(view.image_path)}" alt="" loading="lazy">
      </a>
      <div class="editor-image-body">
        <strong>${i === 0 ? 'Vignette (screenshot principal)' : `Indice ${i}`}</strong>
        <span class="muted">
          Cadrage actuel ${zoomLabel(view.zoom)}
          ${modified
            ? `<span class="badge badge-warn">modifié — départ ${zoomLabel(view.start_zoom)}</span>`
            : '<span class="badge">= cadrage de départ</span>'}
        </span>
        ${i === 0
          ? '<span class="muted">Toujours visible par les joueurs</span>'
          : `<label class="switch">
               <input type="checkbox" data-act="visible" ${view.visible ? 'checked' : ''}>
               <span class="switch-track"></span>
               <span>${view.visible ? 'Visible par les joueurs' : 'Caché'}</span>
             </label>`}
        <div class="editor-tools">
          <button type="button" class="btn btn-small btn-primary" data-act="crop">Recadrer / zoomer</button>
          <button type="button" class="btn btn-small" data-act="restore" ${modified ? '' : 'disabled'}>Revenir au cadrage de départ</button>
          <button type="button" class="btn btn-small" data-act="up" ${i === 0 ? 'disabled' : ''} title="Monter">&uarr;</button>
          <button type="button" class="btn btn-small" data-act="down" ${i === screen.views.length - 1 ? 'disabled' : ''} title="Descendre">&darr;</button>
          <button type="button" class="btn btn-small btn-danger" data-act="delete">Supprimer</button>
        </div>
      </div>`;

    const visibleInput = row.querySelector('[data-act="visible"]');
    if (visibleInput) {
      visibleInput.addEventListener('change', () => run(async () => {
        check(await supabase.from('screen_views').update({ visible: visibleInput.checked }).eq('id', view.id));
      }, visibleInput.checked ? 'Indice révélé aux joueurs' : 'Indice caché'));
    }
    row.querySelector('[data-act="crop"]').addEventListener('click', () => openCropper(screen.id, view.id));
    row.querySelector('[data-act="restore"]').addEventListener('click', () => run(() => restoreStartView(view), 'Cadrage de départ rétabli'));
    row.querySelector('[data-act="up"]').addEventListener('click', () => run(() => moveView(screen, i, -1)));
    row.querySelector('[data-act="down"]').addEventListener('click', () => run(() => moveView(screen, i, 1)));
    row.querySelector('[data-act="delete"]').addEventListener('click', () => {
      if (screen.views.length === 1) {
        toast('C’est la seule vue : supprime plutôt le screenshot entier.', true);
        return;
      }
      if (confirm(i === 0 ? 'Supprimer la vignette ? L’indice suivant deviendra la vignette.' : 'Supprimer cet indice ?')) {
        run(() => deleteView(screen, view), 'Vue supprimée');
      }
    });
    listEl.appendChild(row);
  });

  $('ed-solved').addEventListener('change', (e) => run(async () => {
    check(await supabase.from('screens').update({ solved: e.target.checked }).eq('id', screen.id));
  }, e.target.checked ? 'Marqué comme résolu' : 'Marqué comme non résolu'));
  $('ed-left').addEventListener('click', () => run(() => moveScreen(index, -1)));
  $('ed-right').addEventListener('click', () => run(() => moveScreen(index, 1)));
  $('ed-delete').addEventListener('click', () => {
    if (confirm(`Supprimer le screenshot n°${index + 1} et tous ses indices ?`)) {
      run(() => deleteScreen(screen), 'Screenshot supprimé');
    }
  });
  $('ed-add-hint').addEventListener('click', () => openCropper(screen.id, null));
}

// ---------- Outil de cadrage ----------

const cropStage = $('crop-stage');
const cropImg = $('crop-img');
const miniMap = $('crop-minimap');
const miniImg = $('crop-mini-img');
const miniCurrent = $('mini-current');
const miniStart = $('mini-start');
const zoomInput = $('crop-zoom');
const zoomValue = $('crop-zoom-value');
const cropActions = $('crop-actions');

// crop = { screenId, viewId (null = nouvel indice), img, zoom, cx, cy, start: {zoom,cx,cy} | null }
let crop = null;
let drag = null;

const zoomToSlider = (z) => Math.round((Math.log(z) / Math.log(MAX_ZOOM)) * 1000);
const sliderToZoom = (v) => Math.pow(MAX_ZOOM, v / 1000);

function geometry(view = crop) {
  return viewGeometry(crop.img.naturalWidth, crop.img.naturalHeight, view.zoom, view.cx, view.cy);
}

function setRect(el, g) {
  el.style.left = `${g.left * 100}%`;
  el.style.top = `${g.top * 100}%`;
  el.style.width = `${g.visW * 100}%`;
  el.style.height = `${g.visH * 100}%`;
}

function drawCrop() {
  const g = geometry();
  crop.cx = g.cx; // bornage : l'image couvre toujours le cadre
  crop.cy = g.cy;
  placeImage(cropImg, g);
  setRect(miniCurrent, g);
  if (crop.start) {
    miniStart.hidden = false;
    setRect(miniStart, geometry(crop.start));
  } else {
    miniStart.hidden = true;
  }
  zoomValue.textContent = zoomLabel(crop.zoom);
  zoomInput.value = zoomToSlider(crop.zoom);
}

/** Zoome en gardant fixe le point du cadre situé en (fx, fy) (0..1) */
function zoomAt(newZoom, fx = 0.5, fy = 0.5) {
  const g = geometry();
  const px = g.cx + (fx - 0.5) / g.W;
  const py = g.cy + (fy - 0.5) / g.H;
  crop.zoom = clamp(newZoom, 1, MAX_ZOOM);
  const g2 = viewGeometry(crop.img.naturalWidth, crop.img.naturalHeight, crop.zoom, 0.5, 0.5);
  crop.cx = px - (fx - 0.5) / g2.W;
  crop.cy = py - (fy - 0.5) / g2.H;
  drawCrop();
}

/** Déplace le cadrage d'une fraction de la zone visible */
function pan(dx, dy, step = 0.25) {
  const g = geometry();
  crop.cx += dx * step * g.visW;
  crop.cy += dy * step * g.visH;
  drawCrop();
}

async function openCropper(screenId, viewId) {
  const screen = findScreen(screenId);
  if (!screen) return;
  busyEl.hidden = false;
  let img;
  try {
    img = await loadSource(screen);
  } catch (err) {
    console.error(err);
    toast('Impossible de charger l’image source', true);
    return;
  } finally {
    busyEl.hidden = true;
  }

  const index = screens.indexOf(screen);
  const view = viewId ? screen.views.find((v) => v.id === viewId) : null;
  // Nouvel indice : on part du cadrage actuel de la vignette, un peu dézoomé
  const base = view || screen.views[0] || { zoom: 1, cx: 0.5, cy: 0.5 };
  crop = {
    screenId,
    viewId: view ? view.id : null,
    img,
    zoom: view ? base.zoom : Math.max(1, base.zoom / 2),
    cx: base.cx,
    cy: base.cy,
    start: view ? { zoom: view.start_zoom, cx: view.start_cx, cy: view.start_cy } : null,
  };

  const viewIndex = view ? screen.views.indexOf(view) : screen.views.length;
  $('crop-title').textContent = `Screenshot n°${index + 1} — ${viewIndex === 0 ? 'Vignette' : `Indice ${viewIndex}`}${view ? '' : ' (nouveau)'}`;
  cropImg.src = img.src;
  miniImg.src = img.src;
  miniMap.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`;

  cropActions.innerHTML = view
    ? `<button type="button" class="btn btn-primary" data-crop="apply">Appliquer ce cadrage</button>
       <p class="crop-hint">${viewIndex === 0 || view.visible ? 'Les joueurs le verront immédiatement.' : 'L’indice reste caché tant que tu ne l’affiches pas.'} Le cadrage de départ est conservé.</p>
       <button type="button" class="btn" data-crop="start">Définir comme cadrage de départ</button>
       <p class="crop-hint">Le cadrage de départ est celui que retrouve l’image lors d’une réinitialisation.</p>
       <button type="button" class="btn" data-crop="load-start">Recharger le cadrage de départ</button>
       <button type="button" class="btn" data-crop-close>Annuler</button>`
    : `<button type="button" class="btn btn-primary" data-crop="create">Créer l'indice (caché)</button>
       <p class="crop-hint">Astuce : dézoome par rapport à la vignette pour en dévoiler davantage.</p>
       <button type="button" class="btn" data-crop-close>Annuler</button>`;

  cropperEl.hidden = false;
  document.body.classList.add('no-scroll');
  drawCrop();
  cropStage.focus();
}

function closeCropper() {
  crop = null;
  drag = null;
  cropperEl.hidden = true;
  if (!editingId) document.body.classList.remove('no-scroll');
}

cropperEl.addEventListener('click', async (e) => {
  if (!crop) return;
  if (e.target.closest('[data-crop-close]')) { closeCropper(); return; }

  const panBtn = e.target.closest('[data-pan]');
  if (panBtn) {
    const [dx, dy] = panBtn.dataset.pan.split(',').map(Number);
    pan(dx, dy);
    return;
  }
  if (e.target.closest('[data-center]')) { crop.cx = 0.5; crop.cy = 0.5; drawCrop(); return; }
  const zoomBtn = e.target.closest('[data-zoom]');
  if (zoomBtn) { zoomAt(crop.zoom * (zoomBtn.dataset.zoom === 'in' ? 1.25 : 0.8)); return; }

  const action = e.target.closest('[data-crop]')?.dataset.crop;
  if (!action) return;
  const screen = findScreen(crop.screenId);
  const view = crop.viewId ? screen?.views.find((v) => v.id === crop.viewId) : null;
  const values = { zoom: crop.zoom, cx: crop.cx, cy: crop.cy };

  if (action === 'load-start' && crop.start) {
    Object.assign(crop, crop.start);
    drawCrop();
    return;
  }
  if (!screen || (action !== 'create' && !view)) { closeCropper(); return; }

  closeCropper();
  if (action === 'apply') await run(() => applyView(screen, view, values), 'Cadrage appliqué');
  if (action === 'start') await run(() => setStartView(screen, view, values), 'Cadrage de départ enregistré');
  if (action === 'create') await run(() => createHintView(screen, values), 'Indice créé (caché)');
});

zoomInput.addEventListener('input', () => {
  if (crop) zoomAt(sliderToZoom(Number(zoomInput.value)));
});

cropStage.addEventListener('wheel', (e) => {
  if (!crop) return;
  e.preventDefault();
  const r = cropStage.getBoundingClientRect();
  const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
  zoomAt(crop.zoom * factor, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
}, { passive: false });

cropStage.addEventListener('pointerdown', (e) => {
  if (!crop) return;
  drag = { x: e.clientX, y: e.clientY, cx: crop.cx, cy: crop.cy };
  cropStage.setPointerCapture(e.pointerId);
  cropStage.classList.add('is-dragging');
});

cropStage.addEventListener('pointermove', (e) => {
  if (!crop || !drag) return;
  const r = cropStage.getBoundingClientRect();
  const g = geometry();
  crop.cx = drag.cx - (e.clientX - drag.x) / r.width / g.W;
  crop.cy = drag.cy - (e.clientY - drag.y) / r.height / g.H;
  drawCrop();
});

const endDrag = () => { drag = null; cropStage.classList.remove('is-dragging'); };
cropStage.addEventListener('pointerup', endDrag);
cropStage.addEventListener('pointercancel', endDrag);

// Clic sur la mini-carte : centre le cadrage à cet endroit
miniMap.addEventListener('click', (e) => {
  if (!crop) return;
  const r = miniMap.getBoundingClientRect();
  crop.cx = (e.clientX - r.left) / r.width;
  crop.cy = (e.clientY - r.top) / r.height;
  drawCrop();
});

// ---------- Clavier ----------

document.addEventListener('keydown', (e) => {
  if (crop) {
    const step = e.shiftKey ? 0.5 : 0.1;
    const moves = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (moves[e.key]) { e.preventDefault(); pan(...moves[e.key], step); return; }
    if (e.key === '+' || e.key === '=') { zoomAt(crop.zoom * 1.25); return; }
    if (e.key === '-' || e.key === '_') { zoomAt(crop.zoom * 0.8); return; }
    if (e.key === 'Escape') { closeCropper(); return; }
    return;
  }
  if (e.key === 'Escape' && editingId) closeEditor();
});

// ---------- Nouveau screenshot ----------

$('new-screen-input').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  const created = await run(async () => {
    let last = null;
    for (const file of files) last = await createScreen(file);
    return last;
  }, files.length > 1 ? `${files.length} screenshots ajoutés` : 'Screenshot ajouté — règle maintenant son cadrage de départ');
  // Un seul fichier : on ouvre directement l'outil de cadrage sur la vignette
  if (created && files.length === 1) {
    openEditor(created.screenId);
    openCropper(created.screenId, created.viewId);
  }
});

// ---------- Chargement / temps réel ----------

async function refreshAll() {
  const [pot, list] = await Promise.all([fetchPot(), fetchScreens()]);
  screens = list;
  potEl.innerHTML = moneyHTML(pot);
  renderGallery();
  renderEditor();
}

function startDashboard() {
  loginEl.hidden = true;
  dashboardEl.hidden = false;
  if (started) return;
  started = true;
  refreshAll().catch((err) => toast(err.message, true));
  channel = onLiveUpdate(() => refreshAll().catch(console.error));
}

function showLogin() {
  dashboardEl.hidden = true;
  loginEl.hidden = false;
}

// ---------- Authentification ----------

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  $('login-error').textContent = '';
  const { error } = await supabase.auth.signInWithPassword({
    email: form.get('email'),
    password: form.get('password'),
  });
  if (error) $('login-error').textContent = 'Identifiants incorrects.';
});

$('logout').addEventListener('click', async () => {
  await supabase.auth.signOut();
  location.reload();
});

if (!isConfigured) {
  loginEl.hidden = false;
  showConfigWarning(loginEl);
} else {
  const { data } = await supabase.auth.getSession();
  if (data.session) startDashboard(); else showLogin();
  supabase.auth.onAuthStateChange((_event, session) => {
    if (session) startDashboard();
  });
}
