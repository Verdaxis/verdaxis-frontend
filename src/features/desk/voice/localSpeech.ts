// The gateway sends its checked wording without PCM when it withholds a
// recording. A browser voice may be remote, even if it is the default.
const START_TIMEOUT_MS = 2_000;
const digits = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const zhDigits = '零一二三四五六七八九';
const amount = /([+−-])?((?:US)?\$|USD\s+)?([+−-])?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?:\s*(USD\b|美元))?(?:(\s*(?:\/\s*|per\s+)(?:mt\b|(?:metric\s+)?tonne\b|公吨|吨))|(\s*mt(?![\w/-])))?/gi;
const priceUnit = /(^|[^\w./+-])USD\s*\/\s*MT(?![\w/-])/gi;
const comparisons: Record<string, [string, string]> = {
  '<': ['below', '低于'], '≤': ['at or below', '不高于'],
  '>': ['above', '高于'], '≥': ['at least', '不低于'],
};

/** Preserve every decimal digit and sign. An engine may otherwise read
 * -$0.035/mt as cents, omit the minus or pronounce "mount". */
export function forSpeech(text: string, chinese: boolean) {
  const words = text.replaceAll('<=', '≤').replaceAll('>=', '≥')
    .replace(/\s*([<>≤≥])\s*(?=[+−$\d-]|USD)/gi,
      (_, operator) => chinese ? comparisons[operator][1] : ' ' + comparisons[operator][0] + ' ');
  return words.replace(amount, (raw, sign, dollars, innerSign, integer, fraction, currency, rate, volume, index) => {
    if (index && (/[a-zA-Z0-9]/.test(words[index - 1]) || (volume && /[_./]/.test(words[index - 1])))) return raw;
    const polarity = sign || innerSign;
    const usd = dollars || currency;
    if ((!usd && !rate && !volume && !polarity) || (volume && usd)) return raw;
    const negative = polarity && polarity !== '+';
    const whole = integer.replaceAll(',', '');
    if (chinese) {
      const decimal = fraction ? '点' + [...fraction].map(d => zhDigits[+d]).join('') : '';
      return (rate ? '每吨' : '') + (negative ? '负' : polarity ? '正' : '') + whole + decimal + (usd ? '美元' : volume ? '公吨' : '');
    }
    const decimal = fraction ? ' point ' + [...fraction].map(d => digits[+d]).join(' ') : '';
    // Some local engines pronounce "US" as the pronoun.
    const singular = whole === '1' && !fraction;
    const unit = usd ? singular ? ' U S dollar' : ' U S dollars'
      : volume ? singular ? ' metric tonne' : ' metric tonnes' : '';
    return (negative ? 'negative ' : polarity ? 'plus ' : '') + whole + decimal + unit + (rate ? ' per metric tonne' : '');
  }).replace(priceUnit, (_, before) => before + (chinese ? '美元每公吨' : 'U S dollars per metric tonne'));
}

function voiceFor(voices: SpeechSynthesisVoice[], chinese: boolean) {
  const language = chinese ? /^(?:zh|cmn)(?:[-_](?:hans|hant|cn|sg|tw)(?:[-_](?:cn|sg|tw))?)?$/i : /^en(?:[-_]|$)/i;
  const matching = voices.filter(voice => voice.localService === true && language.test(voice.lang));
  return matching.find(voice => voice.default) ?? matching[0];
}

interface SpeechEvents {
  stillAllowed: () => boolean;
  onPlayback: (playing: boolean) => void;
  onUnspoken: (text: string) => void;
}

/** One utterance at most, owned by this call. Never resume, interrupt or
 * enqueue behind another use of the page's shared speech synthesizer. */
export function createLocalSpeech(events: SpeechEvents) {
  let active: ((fallback: boolean) => void) | undefined;
  try {
    // Chrome can return an empty list on first use. Ask during the call
    // gesture and check again at playback. Never replay a late answer.
    window.speechSynthesis?.getVoices();
  } catch { /* A speech engine is optional. */ }

  function read(text: string) {
    active?.(false);
    if (!text.trim() || !events.stillAllowed() || document.hidden) return;
    const fallback = () => { if (!document.hidden && events.stillAllowed()) events.onUnspoken(text); };
    try {
      const synth = window.speechSynthesis;
      // Only plain words should reach an engine that might interpret SSML.
      if (!synth || synth.speaking || synth.pending || synth.paused || /<[!?/a-z]/i.test(text)) return fallback();
      const chinese = /\p{Script=Han}/u.test(text);
      const voice = voiceFor(synth.getVoices(), chinese);
      if (!voice) return fallback();
      const utterance = new SpeechSynthesisUtterance(forSpeech(text, chinese));
      utterance.voice = voice;
      utterance.lang = voice.lang;
      if (utterance.voice !== voice || utterance.voice.localService !== true) return fallback();

      let started = false;
      const checkAccess = () => {
        if (active !== stop) return false;
        if (events.stillAllowed() && !document.hidden) return true;
        stop(false);
        return false;
      };
      const finish = (announce: boolean, cancel: boolean) => {
        if (active !== stop) return;
        active = undefined;
        clearTimeout(timer);
        utterance.onstart = utterance.onend = utterance.onerror = utterance.onboundary = null;
        utterance.onpause = utterance.onresume = null;
        // cancel() is page-wide. Use it only for an outstanding utterance
        // we issued into an idle queue, never after onend or onerror.
        if (cancel) {
          try { synth.cancel(); } catch { /* The engine may have gone away. */ }
        }
        if (started) events.onPlayback(false);
        if (announce) fallback();
      };
      const stop = (announce: boolean) => finish(announce, true);
      let timer = setTimeout(() => stop(true), START_TIMEOUT_MS);
      active = stop;
      utterance.onstart = () => {
        if (started || !checkAccess()) return;
        started = true;
        clearTimeout(timer);
        // Some implementations lose the end event after a device change.
        timer = setTimeout(() => stop(true), Math.max(30_000, utterance.text.length * 500));
        events.onPlayback(true);
      };
      // A muted call sends no microphone frames to recheck access.
      utterance.onboundary = checkAccess;
      utterance.onpause = () => { if (started && checkAccess()) events.onPlayback(false); };
      utterance.onresume = () => { if (started && checkAccess()) events.onPlayback(true); };
      utterance.onend = () => finish(!started, false);
      utterance.onerror = () => finish(true, false);
      try { synth.speak(utterance); } catch { finish(true, false); }
    } catch {
      fallback();
    }
  }

  return { read, stop: (announce = false) => active?.(announce) };
}
