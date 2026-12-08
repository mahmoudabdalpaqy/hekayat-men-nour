import fs from 'node:fs';

export interface CaptionSegment {
  start: number;
  end: number;
  text: string;
}

/** Splits narration into short readable phrases (sentence marks first, then word wrap). */
export function splitCaptionPhrases(text: string, maxChars = 34): string[] {
  const clean = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const sentences = clean.split(/(?<=[.!?؟،؛:,;])\s+/).filter(Boolean);
  const phrases: string[] = [];
  for (const sentence of sentences) {
    let line = '';
    for (const word of sentence.split(' ')) {
      if (line && (line + ' ' + word).length > maxChars) {
        phrases.push(line);
        line = word;
      } else {
        line = line ? `${line} ${word}` : word;
      }
    }
    if (line) phrases.push(line);
  }
  return phrases;
}

/** Times phrases across a scene proportionally to their length (works without any speech recognition). */
export function timeCaptionPhrases(phrases: string[], durationSec: number, padSec = 0.25): CaptionSegment[] {
  if (phrases.length === 0 || !(durationSec > 0)) return [];
  const start = Math.min(padSec, durationSec / 4);
  const span = Math.max(0.5, durationSec - start * 2);
  const total = phrases.reduce((a, p) => a + p.length, 0) || 1;
  let cursor = start;
  return phrases.map((text) => {
    const len = (text.length / total) * span;
    const seg = { start: cursor, end: cursor + len, text };
    cursor += len;
    return seg;
  });
}

function assTime(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = s - h * 3600 - m * 60;
  return `${h}:${String(m).padStart(2, '0')}:${rest.toFixed(2).padStart(5, '0')}`;
}

function assEscape(text: string): string {
  return text.replace(/\\/g, '').replace(/[{}]/g, '').replace(/[\r\n]+/g, ' ');
}

/** ASS subtitle file text; libass does Arabic shaping and right-to-left ordering. */
export function buildAss(segments: CaptionSegment[], width: number, height: number, fontName = 'Noto Sans Arabic'): string {
  const fontSize = Math.round(Math.min(width, height) * 0.052);
  const marginV = Math.round(height * (height > width ? 0.16 : 0.09));
  const marginH = Math.round(width * 0.08);
  const usable = Math.max(120, width - marginH * 2);
  // Rough per-character advance for Arabic at this size; used to wrap before libass has to.
  const charW = fontSize * 0.56;
  const perLine = Math.max(12, Math.floor(usable / charW));
  const wrapLines = (text: string): string[] => {
    const words = text.split(' ').filter(Boolean);
    const lines: string[] = [];
    let line = '';
    for (const word of words) {
      if (line && (line + ' ' + word).length > perLine) {
        lines.push(line);
        line = word;
      } else {
        line = line ? `${line} ${word}` : word;
      }
    }
    if (line) lines.push(line);
    return lines.length ? lines : [text];
  };
  // Each line becomes its own cue, so every line gets a centred box of its own width.
  // One cue with a hard line break made the second line's box sit off-centre under libass.
  const cues: CaptionSegment[] = [];
  for (const seg of segments) {
    const lines = wrapLines(seg.text);
    if (lines.length <= 1) {
      cues.push({ ...seg, text: lines[0] ?? seg.text });
      continue;
    }
    const totalChars = lines.reduce((a, l) => a + l.length, 0) || 1;
    let cursor = seg.start;
    const span = Math.max(0.4, seg.end - seg.start);
    for (const line of lines.slice(0, 3)) {
      const len = (line.length / totalChars) * span;
      cues.push({ start: cursor, end: cursor + len, text: line });
      cursor += len;
    }
  }
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    // BorderStyle 3 = opaque box behind the text, so white text stays readable on a white page.
    // Shadow 0 and a 4px outline keep a single crisp copy of each glyph.
    `Style: Default,${fontName},${fontSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&HCC000000,-1,0,0,0,100,100,0,0,3,4,0,2,${marginH},${marginH},${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const events = cues.map(
    (s) => `Dialogue: 0,${assTime(s.start)},${assTime(s.end)},Default,,0,0,0,,${assEscape(s.text)}`
  );
  return [...header, ...events, ''].join('\n');
}

export function writeAssFile(filePath: string, segments: CaptionSegment[], width: number, height: number): void {
  fs.writeFileSync(filePath, buildAss(segments, width, height), 'utf8');
}

export function resolveFontsDir(): string | null {
  const candidates = [process.env.CAPTION_FONTS_DIR, '/usr/share/fonts/truetype/noto', '/usr/share/fonts/opentype/noto', '/usr/share/fonts'];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

/** SRT clock: `HH:MM:SS,mmm` (the format every player and YouTube expects). */
export function srtTime(sec: number): string {
  const total = Math.max(0, sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = Math.floor(total % 60);
  const ms = Math.round((total - Math.floor(total)) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export interface SrtResult {
  srt: string;
  segments: CaptionSegment[];
  totalSec: number;
}

/**
 * A subtitle file for a whole video, built from the scenes themselves: each scene's text is split into readable
 * phrases and timed across that scene, and the scenes follow each other on one timeline. No speech recognition,
 * no model, no cost, and the words are exactly the words on screen.
 */
export function srtFromScenes(scenes: Array<{ text: string; durationSec: number }>, maxChars = 42): SrtResult {
  const segments: CaptionSegment[] = [];
  let cursor = 0;
  for (const scene of scenes) {
    const duration = Math.max(1, Number(scene.durationSec) || 1);
    const phrases = splitCaptionPhrases(scene.text, maxChars);
    for (const seg of timeCaptionPhrases(phrases, duration)) {
      segments.push({ start: cursor + seg.start, end: cursor + seg.end, text: seg.text });
    }
    cursor += duration;
  }
  const lines: string[] = [];
  segments.forEach((seg, i) => {
    lines.push(String(i + 1), `${srtTime(seg.start)} --> ${srtTime(seg.end)}`, seg.text, '');
  });
  return { srt: lines.join('\n'), segments, totalSec: cursor };
}

export function writeSrtFile(filePath: string, result: SrtResult): void {
  fs.writeFileSync(filePath, result.srt, 'utf8');
}
