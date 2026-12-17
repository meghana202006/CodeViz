import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PRESET_LIST, getCuratedPreset, parseSampleFile } from '@/lib/presets';
import { parseFrames, type TraceFrame } from '@/lib/trace';
import type { SamplePresetId } from '@/lib/types';
import { buildScenes, type Scene } from '@/src/renderer/scene';
import { stepToFrame } from '@/src/utils/stepFrames';

/** Phase E3: in Auto view, a structure that did not change never slides as a whole between steps. */

function traces(): [string, TraceFrame[]][] {
  const out: [string, TraceFrame[]][] = [];
  const fixtures = 'src/renderer/__tests__/fixtures';
  for (const file of readdirSync(fixtures)) out.push([`fixture ${file}`, parseFrames(JSON.parse(readFileSync(`${fixtures}/${file}`, 'utf8')))!]);
  for (const file of readdirSync('public/samples')) {
    const sample = parseSampleFile(file.replace(/\.json$/, '') as SamplePresetId, JSON.parse(readFileSync(`public/samples/${file}`, 'utf8')));
    out.push([`sample ${file}`, sample.steps.map((step, i) => step.frame ?? stepToFrame(step, i))]);
  }
  for (const meta of PRESET_LIST) {
    let steps;
    try { steps = getCuratedPreset(meta.id as never).steps; } catch { continue; }
    out.push([`preset ${meta.id}`, steps.map((step, i) => step.frame ?? stepToFrame(step, i))]);
  }
  return out;
}

/** Same members, same inner layout, different origin: the whole structure moved for nothing. */
function bystanderShifts(previous: Scene, scene: Scene): string[] {
  const out: string[] = [];
  scene.structures.forEach((now) => {
    const before = previous.structures.find((s) => s.ids.length === now.ids.length && now.ids.every((id) => s.ids.includes(id)));
    if (!before || (before.x === now.x && before.y === now.y)) return;
    const same = now.ids.every((id) => {
      const a = previous.boxes.get(id);
      const b = scene.boxes.get(id);
      return a && b && a.x - before.x === b.x - now.x && a.y - before.y === b.y - now.y && a.w === b.w && a.h === b.h;
    });
    if (same) out.push(`${now.kind}[${now.ids.length}] (${before.x},${before.y})->(${now.x},${now.y})`);
  });
  return out;
}

describe('stage stability (Auto view)', () => {
  const all = traces();

  it('covers the real traces', () => {
    expect(all.length).toBeGreaterThan(10);
  });

  it('never slides an unchanged structure in any real trace or sample', () => {
    const found: string[] = [];
    for (const [name, frames] of all) {
      const scenes = buildScenes(frames, 'auto');
      scenes.forEach((scene, k) => {
        if (k) bystanderShifts(scenes[k - 1], scene).forEach((shift) => found.push(`${name} step ${k}: ${shift}`));
      });
    }
    expect(found).toEqual([]);
  });

  it('only grows the stage once areas are in use, so the camera never zooms back in', () => {
    const found: string[] = [];
    for (const [name, frames] of all) {
      const scenes = buildScenes(frames, 'auto');
      if (!scenes.some((scene) => scene.structures.some((s) => s.area))) continue;
      scenes.forEach((scene, k) => {
        if (k && (scene.width < scenes[k - 1].width || scene.height < scenes[k - 1].height)) found.push(`${name} step ${k}`);
      });
    }
    expect(found).toEqual([]);
  });

  it('keeps every tray piece below the main area and the input strip on top', () => {
    for (const [name, frames] of all) {
      buildScenes(frames, 'auto').forEach((scene, k) => {
        const inputs = scene.structures.filter((s) => s.area === 'input');
        const mains = scene.structures.filter((s) => s.area === 'main');
        const trays = scene.structures.filter((s) => s.area === 'tray');
        const stripBottom = Math.max(0, ...inputs.map((s) => s.y + s.h));
        mains.forEach((s) => expect(s.y, `${name} step ${k}`).toBeGreaterThanOrEqual(stripBottom));
        if (trays.length) {
          expect(scene.tray, `${name} step ${k}`).toBeDefined();
          const mainBottom = Math.max(0, ...mains.map((s) => s.y + s.h));
          trays.forEach((s) => expect(s.y, `${name} step ${k}`).toBeGreaterThanOrEqual(mainBottom));
        }
      });
    }
  });
});
