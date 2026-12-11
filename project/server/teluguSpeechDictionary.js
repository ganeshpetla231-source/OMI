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
  TypeScript: 'టైప్‌స్క్రిప్ట్',
  Python: 'పైథాన్',
  Java: 'జావా',
  Angular: 'యాంగ్యులర్',
  Docker: 'డాకర్',
  Kubernetes: 'కుబర్నెటీస్',
  GitHub: 'గిట్‌హబ్',
  database: 'డేటాబేస్',
  frontend: 'ఫ్రంట్ఎండ్',
  backend: 'బ్యాక్ఎండ్',
  server: 'సర్వర్',
  function: 'ఫంక్షన్',
  component: 'కాంపోనెంట్',
  interview: 'ఇంటర్వ్యూ',
  resume: 'రెజ్యూమ్',
  project: 'ప్రాజెక్ట్',
  array: 'అరే',
  object: 'ఆబ్జెక్ట్',
  class: 'క్లాస్',
  hooks: 'హుక్స్',
  state: 'స్టేట్',
  props: 'ప్రాప్స్',
});

// Short all-capital acronyms (AWS, DSA, OOP…) are read letter by letter in Telugu.
const TELUGU_LETTER_NAMES = Object.freeze({
  A: 'ఏ', B: 'బీ', C: 'సీ', D: 'డీ', E: 'ఈ', F: 'ఎఫ్', G: 'జీ', H: 'హెచ్', I: 'ఐ',
  J: 'జే', K: 'కే', L: 'ఎల్', M: 'ఎమ్', N: 'ఎన్', O: 'ఓ', P: 'పీ', Q: 'క్యూ', R: 'ఆర్',
  S: 'ఎస్', T: 'టీ', U: 'యూ', V: 'వీ', W: 'డబ్ల్యూ', X: 'ఎక్స్', Y: 'వై', Z: 'జెడ్'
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
  text = text.replace(/\b[A-Z]{2,5}\b/gu, (acronym) => [...acronym]
    .map((letter) => TELUGU_LETTER_NAMES[letter] || letter)
    .join(''));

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
