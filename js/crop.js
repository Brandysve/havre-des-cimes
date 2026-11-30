// Géométrie du cadrage (zoom + centre) et rendu des images recadrées.
//
// Un cadrage = { zoom, cx, cy }
//  - zoom : 1 = l'image remplit exactement le cadre 16:9 ("cover"), 2 = deux fois plus près, etc.
//  - cx, cy : point de l'image (0..1) placé au centre du cadre.
import { RENDER_WIDTH, RENDER_HEIGHT } from './config.js';

export const FRAME_ASPECT = RENDER_WIDTH / RENDER_HEIGHT;

export const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

/**
 * Calcule la partie visible de l'image.
 * W/H : taille de l'image exprimée en "largeurs/hauteurs de cadre".
 * visW/visH : fraction de l'image visible ; left/top : coin haut-gauche visible (0..1).
 * cx/cy sont bornés pour que l'image couvre toujours tout le cadre.
 */
export function viewGeometry(w, h, zoom, cx, cy) {
  const aspect = w / h;
  const baseW = aspect > FRAME_ASPECT ? aspect / FRAME_ASPECT : 1;
  const baseH = aspect > FRAME_ASPECT ? 1 : FRAME_ASPECT / aspect;
  const W = baseW * zoom;
  const H = baseH * zoom;
  const hx = 0.5 / W;
  const hy = 0.5 / H;
  const x = clamp(cx, hx, 1 - hx);
  const y = clamp(cy, hy, 1 - hy);
  return { W, H, cx: x, cy: y, visW: 1 / W, visH: 1 / H, left: x - hx, top: y - hy };
}

/** Positionne une <img> (absolue) dans un cadre 16:9 selon la géométrie */
export function placeImage(el, g) {
  el.style.width = `${g.W * 100}%`;
  el.style.height = `${g.H * 100}%`;
  el.style.left = `${(0.5 - g.cx * g.W) * 100}%`;
  el.style.top = `${(0.5 - g.cy * g.H) * 100}%`;
}

/** Génère l'image recadrée (1920×1080) à partir de l'image source chargée */
export function renderViewBlob(img, view) {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const g = viewGeometry(w, h, view.zoom, view.cx, view.cy);
  const canvas = document.createElement('canvas');
  canvas.width = RENDER_WIDTH;
  canvas.height = RENDER_HEIGHT;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, g.left * w, g.top * h, g.visW * w, g.visH * h, 0, 0, RENDER_WIDTH, RENDER_HEIGHT);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Rendu de l’image impossible'))), 'image/webp', 0.9);
  });
}
