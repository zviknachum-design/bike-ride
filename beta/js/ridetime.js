// How long a route takes, the same formula as the Android app (core/RideTime.kt, his way 2026-12-30):
// 6 min per km × (1 + 0.5 × single share), +1 min per 10 m up, −1 min per 30 m down (at most a third), +30 min coffee,
// times his own pace once rides have taught it.
import { dist } from './geo.js';
const K = 'bike.pace';
const pace = () => { try { return JSON.parse(localStorage.getItem(K)) || { f: 1, n: 0 } } catch { return { f: 1, n: 0 } } };

export function movingFormula(km, gain, loss, single) {
  const ride = km * 6 * (1 + 0.5 * Math.min(1, Math.max(0, single || 0)));
  return ride + gain / 10 - Math.min(loss / 30, ride / 3);
}
export const minutes = (km, gain, loss, single) => movingFormula(km, gain, loss, single) * pace().f + 30;
export function he(min) { const m = Math.round(min / 5) * 5; return `כ-${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} שעות` }
export const text = (km, gain, loss, single) => he(minutes(km, gain, loss, single));
export function calibratedNote() { const n = pace().n; return n > 0 ? ` (מכויל לפי ${n} ${n === 1 ? 'רכיבה' : 'רכיבות'})` : '' }

/** minutes spent moving: gaps up to a minute while going 3 km/h or more */
export function movingMinutes(pts) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i]; if (!a.t || !b.t) continue;
    const dt = (b.t - a.t) / 1000; if (dt <= 0 || dt > 60) continue;
    if (dist(a.lat, a.lon, b.lat, b.lon) / dt * 3.6 >= 3) s += dt;
  }
  return s / 60;
}
/** learns his pace from one finished ride (3 km and 20 moving minutes or more) */
export function learn(km, gain, loss, moving) {
  if (km < 3 || moving < 20) return;
  const f = movingFormula(km, gain, loss); if (f <= 0) return;
  const p = pace(), ratio = Math.min(2, Math.max(0.5, moving / f));
  localStorage.setItem(K, JSON.stringify({ f: (p.f * p.n + ratio) / (p.n + 1), n: p.n + 1 }));
}
