/** CSS cubic-bezier(0.22, 1, 0.36, 1), sampled so pointer motion eases out instead of jumping. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number) => ((ay * t + by) * t + cy) * t;
  const slopeX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;

  return (progress: number) => {
    if (progress <= 0) return 0;
    if (progress >= 1) return 1;
    let t = progress;
    for (let i = 0; i < 6; i += 1) {
      const error = sampleX(t) - progress;
      const slope = slopeX(t);
      if (Math.abs(error) < 1e-4 || Math.abs(slope) < 1e-4) break;
      t = Math.min(1, Math.max(0, t - error / slope));
    }
    return sampleY(t);
  };
}

export const glideEase = cubicBezier(0.22, 1, 0.36, 1);

export const GLIDE_MS = 420;
export const DISSOLVE_MS = 300;
