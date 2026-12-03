/**
 * Turns tutor text into something a voice can read: C operators become words and markup is
 * dropped. Pure; used by the TTS and mentor routes.
 */
export function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/(\w)\s*->\s*(\w)/g, "$1's $2")
    .replace(/\+\+/g, ' plus plus ')
    .replace(/--(?=\w|\s|$)/g, ' minus minus ')
    .replace(/==/g, ' equals ')
    .replace(/!=/g, ' is not equal to ')
    .replace(/<=/g, ' is at most ')
    .replace(/>=/g, ' is at least ')
    .replace(/&&/g, ' and ')
    .replace(/\|\|/g, ' or ')
    .replace(/\[(\w+)\]/g, ' at $1')
    .replace(/0x[0-9a-f]{4,}/gi, 'this address')
    .replace(/[`*#_>[\]{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Splits text into sentences so the first one can be voiced while the rest is generated. */
export function sentences(text: string): string[] {
  // A sentence ends at . ! or ? followed by a space; dots inside `s.items` or `3.5` do not split.
  return text.split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean);
}
