const TELUGU_SPEECH_DICTIONARY = Object.freeze({
  'Node.js': 'నోడ్ జేఎస్',
  MongoDB: 'మొంగోడీబీ',
  JavaScript: 'జావాస్క్రిప్ట్',
  Express: 'ఎక్స్‌ప్రెస్',
  React: 'రియాక్ట్',
  HTML: 'హెచ్‌టీఎంఎల్',
  CSS: 'సీఎస్ఎస్',
  SQL: 'ఎస్‌క్యూఎల్',
  API: 'ఏపీఐ',
  Git: 'గిట్',
});

export function prepareTeluguSpeechText(value) {
  let text = String(value || '')
    .replace(/```[\s\S]*?(?:```|$)/gu, ' ')
    .replace(/`([^`]+)`/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1');

  for (const [term, pronunciation] of Object.entries(TELUGU_SPEECH_DICTIONARY)) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    text = text.replace(new RegExp(`\\b${escaped}\\b`, 'giu'), pronunciation);
  }

  return text
    .replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\uFE0F\u200D]/gu, '')
    .replace(/[*_~#>|]/gu, ' ')
    .replace(/(^|\n)\s*[-+]\s+/gu, '$1')
    .replace(/\r\n?/gu, '\n')
    .replace(/[^\S\n]+/gu, ' ')
    .replace(/ *\n */gu, '\n')
    .replace(/\n{2,}/gu, '\n')
    .trim();
}
