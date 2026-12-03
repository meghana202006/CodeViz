import { describe, expect, it } from 'vitest';
import { pickVoice } from '@/src/utils/voicePick';

describe('pickVoice', () => {
  it('prefers Edge neural voices over desktop voices', () => {
    const voices = [
      { name: 'Microsoft David Desktop - English (United States)', lang: 'en-US' },
      { name: 'Microsoft Zira Desktop - English (United States)', lang: 'en-US' },
      { name: 'Microsoft Aria Online (Natural) - English (United States)', lang: 'en-US' },
    ];
    expect(pickVoice(voices)?.name).toContain('Aria Online (Natural)');
  });

  it("uses Chrome's Google voice when there is no neural voice", () => {
    const voices = [
      { name: 'Microsoft David Desktop - English (United States)', lang: 'en-US' },
      { name: 'Google US English', lang: 'en-US' },
      { name: 'Google Deutsch', lang: 'de-DE' },
    ];
    expect(pickVoice(voices)?.name).toBe('Google US English');
  });

  it('never picks a non-English voice and returns undefined when none fit', () => {
    expect(pickVoice([{ name: 'Google Deutsch', lang: 'de-DE' }])).toBeUndefined();
    expect(pickVoice([])).toBeUndefined();
  });
});
