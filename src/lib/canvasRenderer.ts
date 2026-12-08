import type { StudioScene } from '../types/studio';

export interface RenderConfig {
  mode: 'whiteboard' | 'infographic' | 'storytelling';
  aspectRatio: '16:9' | '9:16' | '1:1';
  themeColor: string;
  fontFamily: string;
  includeAppLogo: boolean;
  channelName: string;
  includeSourcesOutro: boolean;
  title: string;
  referencesSummary?: string;
  /** false when timed captions are burned later by the server (avoids showing subtitles twice). */
  showSubtitleBar?: boolean;
}

const THEME_PALETTES: Record<
  string,
  { bg: string; card: string; primary: string; gold: string; text: string; muted: string }
> = {
  whiteboard: {
    bg: '#FFFFFF',
    card: '#F7F8F6',
    primary: '#0D5C46',
    gold: '#B48327',
    text: '#14201B',
    muted: '#5A6962',
  },
  emerald: {
    bg: '#F4F6F2',
    card: '#FFFFFF',
    primary: '#0D5C46',
    gold: '#B48327',
    text: '#14201B',
    muted: '#4F5E57',
  },
  parchment: {
    bg: '#FBF7EE',
    card: '#FFFDF8',
    primary: '#7A5416',
    gold: '#0D5C46',
    text: '#241B0E',
    muted: '#6A5B47',
  },
  night: {
    bg: '#0D1714',
    card: '#162420',
    primary: '#34D399',
    gold: '#E5C88B',
    text: '#F1F5F3',
    muted: '#9AB0A6',
  },
};

export function getDimensions(aspectRatio: '16:9' | '9:16' | '1:1', quality: '480p' | '720p' | '1080p') {
  if (quality === '480p') {
    if (aspectRatio === '9:16') return { width: 480, height: 854 };
    if (aspectRatio === '1:1') return { width: 480, height: 480 };
    return { width: 854, height: 480 };
  }
  const high = quality === '1080p';
  if (aspectRatio === '9:16') return high ? { width: 1080, height: 1920 } : { width: 720, height: 1280 };
  if (aspectRatio === '1:1') return high ? { width: 1080, height: 1080 } : { width: 720, height: 720 };
  return high ? { width: 1920, height: 1080 } : { width: 1280, height: 720 };
}

function wrapArabicText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function drawIslamicMotif(
  ctx: CanvasRenderingContext2D,
  motif: StudioScene['visualMotif'],
  cx: number,
  cy: number,
  size: number,
  primary: string,
  gold: string,
  progress: number
) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.lineWidth = Math.max(3, size * 0.025);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = primary;
  ctx.fillStyle = `${primary}16`;

  const p = Math.min(1, Math.max(0.15, progress));

  // Outer 8-pointed Islamic geometric frame
  ctx.save();
  ctx.strokeStyle = gold;
  ctx.globalAlpha = 0.35 * p;
  const r = size * 0.48;
  ctx.strokeRect(-r, -r, r * 2, r * 2);
  ctx.rotate(Math.PI / 4);
  ctx.strokeRect(-r * 0.92, -r * 0.92, r * 1.84, r * 1.84);
  ctx.restore();

  ctx.beginPath();
  if (motif === 'mosque_arch' || motif === 'palm_courtyard') {
    // Pointed arch silhouette (non-figurative Islamic architecture)
    const w = size * 0.56;
    const h = size * 0.62;
    ctx.moveTo(-w / 2, h / 2);
    ctx.lineTo(-w / 2, -h * 0.05);
    ctx.quadraticCurveTo(-w / 2, -h * 0.42, 0, -h * 0.52);
    ctx.quadraticCurveTo(w / 2, -h * 0.42, w / 2, -h * 0.05);
    ctx.lineTo(w / 2, h / 2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Inner lantern line
    ctx.beginPath();
    ctx.strokeStyle = gold;
    ctx.moveTo(0, -h * 0.52);
    ctx.lineTo(0, -h * 0.16);
    ctx.arc(0, -h * 0.1, size * 0.055, 0, Math.PI * 2);
    ctx.stroke();
  } else if (motif === 'manuscript_scroll' || motif === 'timeline_milestone') {
    const w = size * 0.65;
    const h = size * 0.48;
    ctx.roundRect(-w / 2, -h / 2, w, h, 14);
    ctx.fill();
    ctx.stroke();
    // Book spine & text lines
    ctx.beginPath();
    ctx.moveTo(0, -h / 2);
    ctx.lineTo(0, h / 2);
    ctx.strokeStyle = gold;
    for (let i = -1; i <= 1; i++) {
      ctx.moveTo(-w * 0.38, i * h * 0.22);
      ctx.lineTo(-w * 0.1, i * h * 0.22);
      ctx.moveTo(w * 0.1, i * h * 0.22);
      ctx.lineTo(w * 0.38, i * h * 0.22);
    }
    ctx.stroke();
  } else if (motif === 'justice_scale') {
    // Symbolic balance scale
    const s = size * 0.35;
    ctx.moveTo(0, -s);
    ctx.lineTo(0, s);
    ctx.moveTo(-s * 0.6, s);
    ctx.lineTo(s * 0.6, s);
    ctx.moveTo(-s * 0.9, -s * 0.55);
    ctx.lineTo(s * 0.9, -s * 0.55);
    ctx.stroke();
    ctx.beginPath();
    ctx.strokeStyle = gold;
    ctx.arc(-s * 0.85, 0, s * 0.28, 0, Math.PI);
    ctx.moveTo(s * 0.85 - s * 0.28, 0);
    ctx.arc(s * 0.85, 0, s * 0.28, 0, Math.PI);
    ctx.stroke();
  } else if (motif === 'caravan_map' || motif === 'desert_horizon') {
    // Dunes & compass route
    const w = size * 0.72;
    ctx.moveTo(-w / 2, size * 0.18);
    ctx.quadraticCurveTo(-w * 0.18, -size * 0.08, 0, size * 0.12);
    ctx.quadraticCurveTo(w * 0.22, -size * 0.16, w / 2, size * 0.18);
    ctx.stroke();
    ctx.beginPath();
    ctx.setLineDash([8, 8]);
    ctx.strokeStyle = gold;
    ctx.moveTo(-w * 0.35, -size * 0.18);
    ctx.quadraticCurveTo(0, -size * 0.35, w * 0.35, -size * 0.12);
    ctx.stroke();
    ctx.setLineDash([]);
  } else {
    // Crescent & star / lantern
    ctx.arc(0, 0, size * 0.28, 0.35, Math.PI * 1.75);
    ctx.stroke();
    ctx.beginPath();
    ctx.fillStyle = gold;
    ctx.arc(size * 0.12, -size * 0.08, size * 0.06, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

export async function loadImageElement(src?: string): Promise<HTMLImageElement | null> {
  if (!src) return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/**
 * Wraps text into at most maxLines lines by shrinking the font, never by dropping words.
 * Slicing the wrapped lines was what cut the scene headline in half on the page.
 */
function fitText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  fontPx: number,
  fontSpec: (px: number) => string,
  maxLines: number,
  minPx: number,
): { lines: string[]; fontPx: number } {
  let px = fontPx;
  let lines: string[] = [];
  for (;;) {
    ctx.font = fontSpec(px);
    lines = wrapArabicText(ctx, text, maxWidth);
    if (lines.length <= maxLines || px <= minPx) break;
    px = Math.max(minPx, px - Math.max(1, Math.round(fontPx * 0.04)));
  }
  return { lines, fontPx: px };
}

export function renderSceneToCanvas(params: {
  canvas: HTMLCanvasElement;
  scene: StudioScene;
  sceneIndex: number;
  totalScenes: number;
  allScenes: StudioScene[];
  config: RenderConfig;
  progress: number;
  backdropImg?: HTMLImageElement | null;
}) {
  const { canvas, scene, sceneIndex, totalScenes, allScenes, config, progress, backdropImg } = params;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  const palette = THEME_PALETTES[config.mode === 'whiteboard' ? 'whiteboard' : config.themeColor] || THEME_PALETTES.emerald;
  const isPortrait = h > w;

  // "الصفحة": the storytelling layout is a page, so it gets paper instead of the theme ground, and
  // it moves in five small steps across the film (tone, grain, rule weight) so twenty scenes read
  // as one page being turned rather than twenty slides. The steps are paper tones, never hue jumps:
  // the dark-ground channel with gold is a different show, and this one must not look like it.
  // The page is the channel's frame in every layout except the infographic one, which keeps its card.
  // Gating this on 'storytelling' alone left the whiteboard mode drawing the page on a bare white
  // ground with the old border and brand head, which is how a frame ends up half one design.
  const isPage = config.mode !== 'infographic';
  const paperStep = Math.min(4, Math.floor((sceneIndex / Math.max(1, totalScenes)) * 5));
  const PAPER_TONES: readonly (readonly [number, number, number])[] = [
    [247, 244, 234],
    [245, 242, 231],
    [243, 240, 228],
    [241, 237, 224],
    [238, 234, 220],
  ];
  const paper = PAPER_TONES[paperStep];

  ctx.direction = 'rtl';
  ctx.fillStyle = isPage ? `rgb(${paper[0]}, ${paper[1]}, ${paper[2]})` : palette.bg;
  ctx.fillRect(0, 0, w, h);

  if (isPage) {
    // Warm paper light at the top, a faint shadow at the foot, and grain so the ground is a surface
    // rather than a fill. Deterministic per scene, so a re-render of the same book is identical.
    const light = ctx.createLinearGradient(0, 0, 0, h);
    light.addColorStop(0, 'rgba(255, 252, 244, 0.55)');
    light.addColorStop(0.45, 'rgba(255, 252, 244, 0)');
    light.addColorStop(1, 'rgba(120, 96, 54, 0.06)');
    ctx.save();
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, w, h);
    let seed = 1337 + sceneIndex * 97 + paperStep * 13;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    ctx.fillStyle = `rgba(90, 74, 44, ${(0.035 + paperStep * 0.006).toFixed(3)})`;
    const dots = Math.round((w * h) / 500);
    for (let i = 0; i < dots; i += 1) ctx.fillRect(rnd() * w, rnd() * h, 1, 1);
    ctx.restore();
  } else {
    // Subtle decorative border frame (the page layout draws its own margin rule instead)
    ctx.save();
    ctx.strokeStyle = `${palette.gold}44`;
    ctx.lineWidth = 2;
    ctx.strokeRect(24, 24, w - 48, h - 48);
    ctx.restore();
  }

  // Storytelling backdrop image with contrast scrim
  if (config.mode === 'storytelling' && backdropImg) {
    ctx.save();
    const scale = 1 + 0.06 * progress;
    const imgRatio = backdropImg.width / backdropImg.height;
    const canvasRatio = w / h;
    let drawW = w * scale;
    let drawH = h * scale;
    if (imgRatio > canvasRatio) {
      drawW = drawH * imgRatio;
    } else {
      drawH = drawW / imgRatio;
    }
    ctx.globalAlpha = isPage ? (scene.imageCredit ? 0.22 : 0.14) : scene.imageCredit ? 0.5 : 0.28;
    ctx.drawImage(backdropImg, (w - drawW) / 2, (h - drawH) / 2, drawW, drawH);
    if (isPage) {
      // A cream veil keeps a photograph from turning the page into a slide.
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = `rgb(${paper[0]}, ${paper[1]}, ${paper[2]})`;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.restore();
  }

  // Top Header Branding (Logo + Channel Name + Scene Counter)
  ctx.save();
  ctx.textBaseline = 'middle';
  const topY = 56;
  ctx.font = `600 ${Math.round(w * 0.017)}px "${config.fontFamily}", sans-serif`;
  ctx.fillStyle = palette.primary;
  ctx.textAlign = 'right';
  // The app name and the channel name are often the same string; printing both reads as a mistake on
  // a frame he publishes, so an identical part is kept once.
  const brandParts = [config.includeAppLogo ? 'حكايات من نور' : '', (config.channelName || '').trim()].filter(
    Boolean,
  );
  const brandLabel = Array.from(new Set(brandParts)).join(' · ');
  // On a page the running head carries the book and nothing else. When the title is only the app name
  // (a project made before a book is chosen) the head stays empty: printing the brand where the book
  // belongs is the same mistake as printing it twice.
  const pageTitle = (config.title || '').trim();
  // Compared with invisible marks and spacing removed: the app name reaches a project title through the
  // book pipeline and is not always byte-identical to the literal here, and a head that only repeats the
  // brand is not a running head.
  const squash = (s: string) => s.replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\s]/g, '');
  const headLabel = isPage ? (pageTitle && squash(pageTitle) !== squash('حكايات من نور') ? pageTitle : '') : brandLabel;
  if (headLabel) {
    ctx.fillText(headLabel, w - 52, topY);
  }

  ctx.textAlign = 'left';
  ctx.fillStyle = palette.muted;
  ctx.font = `500 ${Math.round(w * 0.014)}px "IBM Plex Mono", monospace`;
  // The page canvas inherits dir=rtl, which makes bidi reorder "1 / 4" into "4 / 1".
  // Force left-to-right just for the counter so the scene number always comes first.
  ctx.direction = 'ltr';
  ctx.fillText(`${sceneIndex + 1} / ${Math.max(1, totalScenes)}`, 52, topY);
  ctx.direction = 'inherit';
  ctx.restore();

  // Mode-specific central layout
  const contentTop = 105;
  const subtitleZoneH = Math.round(h * 0.2);

  if (config.mode === 'infographic') {
    // Infographic: Top Timeline Strip + Central Highlight + Motif
    const stripY = contentTop + 26;
    ctx.save();
    ctx.strokeStyle = `${palette.primary}40`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(80, stripY);
    ctx.lineTo(w - 80, stripY);
    ctx.stroke();

    const stepCount = Math.min(allScenes.length, 8);
    for (let i = 0; i < stepCount; i++) {
      const px = w - 90 - (i / Math.max(1, stepCount - 1)) * (w - 180);
      const active = i === sceneIndex;
      ctx.beginPath();
      ctx.fillStyle = active ? palette.primary : palette.card;
      ctx.strokeStyle = active ? palette.gold : palette.primary;
      ctx.lineWidth = active ? 4 : 2;
      ctx.arc(px, stripY, active ? 13 : 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();

    // Infographic Card
    const cardW = w - 120;
    const cardH = h - stripY - subtitleZoneH - 70;
    const cardX = 60;
    const cardY = stripY + 42;
    ctx.save();
    ctx.fillStyle = palette.card;
    ctx.strokeStyle = `${palette.primary}30`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(cardX, cardY, cardW, cardH, 20);
    ctx.fill();
    ctx.stroke();

    const motifSize = isPortrait ? w * 0.34 : Math.min(cardH * 0.62, w * 0.22);
    const motifX = isPortrait ? w / 2 : cardX + motifSize * 0.72 + 24;
    const motifY = isPortrait ? cardY + motifSize * 0.65 : cardY + cardH / 2;
    drawIslamicMotif(ctx, scene.visualMotif, motifX, motifY, motifSize, palette.primary, palette.gold, progress);

    const textRight = isPortrait ? w - 90 : w - 100;
    const textMaxW = isPortrait ? w - 180 : cardW - motifSize - 110;
    let textY = isPortrait ? motifY + motifSize * 0.68 : cardY + 64;

    if (scene.timelineYear || scene.statHighlight) {
      ctx.textAlign = 'right';
      ctx.fillStyle = palette.gold;
      ctx.font = `700 ${Math.round(w * 0.022)}px "${config.fontFamily}", sans-serif`;
      ctx.fillText(
        [scene.timelineYear, scene.statHighlight].filter(Boolean).join(' · '),
        textRight,
        textY
      );
      textY += Math.round(w * 0.04);
    }

    ctx.textAlign = 'right';
    ctx.fillStyle = palette.text;
    const titleFit = fitText(
      ctx,
      scene.title,
      textMaxW,
      Math.round(w * 0.032),
      (px) => `700 ${px}px "Amiri", serif`,
      3,
      Math.round(w * 0.022),
    );
    ctx.font = `700 ${titleFit.fontPx}px "Amiri", serif`;
    for (const line of titleFit.lines) {
      ctx.fillText(line, textRight, textY);
      textY += Math.round(titleFit.fontPx * 1.38);
    }

    ctx.fillStyle = palette.muted;
    const descFit = fitText(
      ctx,
      scene.visualPrompt,
      textMaxW,
      Math.round(w * 0.018),
      (px) => `400 ${px}px "${config.fontFamily}", sans-serif`,
      3,
      Math.round(w * 0.014),
    );
    ctx.font = `400 ${descFit.fontPx}px "${config.fontFamily}", sans-serif`;
    for (const line of descFit.lines) {
      ctx.fillText(line, textRight, textY + 8);
      textY += Math.round(descFit.fontPx * 1.55);
    }
    ctx.restore();
  } else {
    // "الصفحة" — the frame is a page, not a slide.
    //
    // One idea per frame: the sentence, set as the page's own text at the largest size that still fits
    // three lines, hung from the right margin, with the citation as a footnote under a hairline. There
    // is no icon and no card, because the sentence is the only thing that changes between frames and it
    // has to carry the frame by itself.
    const base = Math.min(w, h);
    const marginX = Math.round(w * 0.075);
    const maxW = w - marginX * 2;
    const blockTop = Math.round(h * (isPortrait ? 0.22 : 0.28));

    const titleFit = fitText(
      ctx,
      scene.title,
      maxW,
      Math.round(base * 0.083),
      (px) => `700 ${px}px "Amiri", serif`,
      3,
      Math.round(base * 0.053),
    );

    ctx.save();
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#1E2A24';
    ctx.font = `700 ${titleFit.fontPx}px "Amiri", serif`;
    let textY = blockTop + titleFit.fontPx;
    for (const line of titleFit.lines) {
      ctx.fillText(line, w - marginX, textY);
      textY += Math.round(titleFit.fontPx * 1.32);
    }

    // The footnote is the only element that proves the standard this channel holds, so it is set
    // deliberately: a hairline first, then the citation under it. With no real citation the whole
    // block is skipped rather than leaving a bare "المرجع:" behind.
    if (scene.sourceCitation && scene.sourceCitation.trim()) {
      const ruleW = Math.round(base * 0.16);
      const ruleY = textY - Math.round(titleFit.fontPx * 0.34) + Math.round(h * 0.055);
      ctx.fillStyle = 'rgba(176, 138, 62, 0.85)';
      ctx.fillRect(w - marginX - ruleW, ruleY, ruleW, Math.max(1, Math.round(base * 0.0028)));
      ctx.fillStyle = '#8A7444';
      ctx.font = `500 ${Math.round(base * 0.030)}px "${config.fontFamily}", sans-serif`;
      ctx.fillText(`المرجع: ${scene.sourceCitation}`, w - marginX, ruleY + Math.round(base * 0.052));
    }

    // Margin rule: the manuscript's frame line, on the side the text hangs from. It thins as the page
    // turns, which is the only ornament this layout allows itself.
    ctx.fillStyle = 'rgba(176, 138, 62, 0.45)';
    ctx.fillRect(
      w - Math.round(w * 0.044),
      Math.round(h * 0.16),
      Math.max(1, 2 - Math.floor(paperStep / 3)),
      Math.round(h * 0.68),
    );
    ctx.restore();
  }

  // Image credit (Commons license + author) stays visible for the whole scene
  if (scene.imageCredit) {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = palette.muted;
    ctx.font = `400 ${Math.max(11, Math.round(w * 0.011))}px "${config.fontFamily}", sans-serif`;
    ctx.fillText(scene.imageCredit.slice(0, 160), w / 2, h - 34, w - 100);
    ctx.restore();
  }

  // Synchronized Arabic Subtitle Bar at Bottom. When the caption repeats the headline that is
  // already drawn above it, nothing is added: one sentence appears once, at the large size.
  if (config.showSubtitleBar === false) return;
  if ((scene.subtitleText ?? '').replace(/\s+/g, ' ').trim() === (scene.title ?? '').replace(/\s+/g, ' ').trim()) return;
  const subBoxW = w - 100;
  const subBoxH = subtitleZoneH - 28;
  const subBoxX = 50;
  const subBoxY = h - subtitleZoneH - 12;

  ctx.save();
  ctx.fillStyle = config.themeColor === 'night' ? 'rgba(10,18,15,0.88)' : 'rgba(20,32,27,0.92)';
  ctx.beginPath();
  ctx.roundRect(subBoxX, subBoxY, subBoxW, subBoxH, 14);
  ctx.fill();
  // Anything drawn past the bar is cut by the bar itself, so a long line can never spill over the slide.
  ctx.clip();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#FFFFFF';
  let subFontSize = isPortrait ? Math.round(w * 0.032) : Math.round(w * 0.022);
  const subText = scene.subtitleText || scene.narrationText;
  const innerW = subBoxW - 60;
  const measure = (size: number) => {
    ctx.font = `500 ${size}px "${config.fontFamily}", sans-serif`;
    return wrapArabicText(ctx, subText, innerW);
  };
  let subLines = measure(subFontSize);
  // Shrink until the longest line fits the bar, so no line is cut and no line sits on top of another.
  for (let guard = 0; guard < 8 && subLines.some((l) => ctx.measureText(l).width > innerW); guard++) {
    subFontSize = Math.max(11, Math.round(subFontSize * 0.9));
    subLines = measure(subFontSize);
  }
  const maxLines = Math.max(1, Math.floor((subBoxH - 8) / (subFontSize * 1.4)));
  subLines = subLines.slice(0, Math.min(3, maxLines));
  const lineH = subFontSize * 1.4;
  const startY = subBoxY + subBoxH / 2 - ((subLines.length - 1) * lineH) / 2;
  subLines.forEach((line, i) => {
    ctx.fillText(line, w / 2, startY + i * lineH);
  });
  ctx.restore();
}
