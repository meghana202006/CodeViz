/**
 * Chooses the most human-sounding browser voice. Windows' default desktop voices
 * ("Microsoft David Desktop") sound robotic; Edge ships free neural voices
 * ("Microsoft Aria Online (Natural)") and Chrome has "Google US English". Pure.
 */

export type VoiceInfo = { name: string; lang: string; localService?: boolean };

/** Higher is more natural. English voices only; 0 means "do not pick". */
export function voiceScore(voice: VoiceInfo): number {
  const lang = voice.lang.toLowerCase();
  if (!lang.startsWith('en')) return 0;
  const name = voice.name;
  let score = 1;
  if (/natural|neural/i.test(name)) score += 100;
  if (/online/i.test(name)) score += 40;
  if (/^Google (US|UK) English/i.test(name)) score += 60;
  if (/Samantha|Ava|Allison|Serena|Karen|Daniel/i.test(name)) score += 30;
  if (/Aria|Jenny|Guy|Ana|Michelle|Emma|Brian|Andrew|Ava/i.test(name)) score += 10;
  if (/desktop|david|zira|mark/i.test(name)) score -= 20;
  if (lang === 'en-us') score += 5;
  else if (lang === 'en-gb' || lang === 'en-in') score += 3;
  return Math.max(score, 1);
}

/** The best voice, or undefined when no English voice exists (the browser default is used). */
export function pickVoice<T extends VoiceInfo>(voices: readonly T[]): T | undefined {
  let best: T | undefined;
  let bestScore = 0;
  for (const voice of voices) {
    const score = voiceScore(voice);
    if (score > bestScore) {
      best = voice;
      bestScore = score;
    }
  }
  return best;
}
