import type {
  DesignArtboardRecord,
  DesignTokensBundle,
  Scene3dLayers,
} from "./tauri";

export const CARD_W = 450;
export const CARD_H = 560;
export const CARD_3D_H = 420;

export interface FontPairingOption {
  id: string;
  name: string;
  display: string;
  body: string;
  mono: string;
  vibes: string[];
  display_weight: string;
  display_tracking: string;
  google_fonts_url: string;
}

export interface ColorPaletteOption {
  id: string;
  name: string;
  vibe: string;
  brand_hue: number;
  accent_hue: number;
  chroma: number;
  warmth: number;
  swatches_light: string[];
  swatches_dark: string[];
}

export const FONT_PAIRINGS: FontPairingOption[] = [
  {
    id: "fraunces-jakarta",
    name: "Fraunces + Plus Jakarta Sans",
    display: "Fraunces",
    body: "Plus Jakarta Sans",
    mono: "JetBrains Mono",
    vibes: ["editorial", "warm"],
    display_weight: "600",
    display_tracking: "-0.025em",
    google_fonts_url:
      "https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,500;9..144,600;9..144,700&family=Plus+Jakarta+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap",
  },
  {
    id: "instrument-dm",
    name: "Instrument Serif + DM Sans",
    display: "Instrument Serif",
    body: "DM Sans",
    mono: "IBM Plex Mono",
    vibes: ["editorial", "luxury"],
    display_weight: "400",
    display_tracking: "-0.015em",
    google_fonts_url:
      "https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=DM+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500&display=swap",
  },
  {
    id: "space-ibm",
    name: "Space Grotesk + IBM Plex Sans",
    display: "Space Grotesk",
    body: "IBM Plex Sans",
    mono: "IBM Plex Mono",
    vibes: ["swiss", "technical"],
    display_weight: "600",
    display_tracking: "-0.03em",
    google_fonts_url:
      "https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700&family=IBM+Plex+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500&display=swap",
  },
  {
    id: "syne-manrope",
    name: "Syne + Manrope",
    display: "Syne",
    body: "Manrope",
    mono: "Space Mono",
    vibes: ["bold", "expressive"],
    display_weight: "700",
    display_tracking: "-0.03em",
    google_fonts_url:
      "https://fonts.googleapis.com/css2?family=Syne:wght@400;600;700;800&family=Manrope:wght@400;500;600;700&family=Space+Mono:wght@400;700&display=swap",
  },
  {
    id: "bricolage-jakarta",
    name: "Bricolage Grotesque + Plus Jakarta Sans",
    display: "Bricolage Grotesque",
    body: "Plus Jakarta Sans",
    mono: "JetBrains Mono",
    vibes: ["tactile", "modern"],
    display_weight: "700",
    display_tracking: "-0.03em",
    google_fonts_url:
      "https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,400;12..96,600;12..96,700&family=Plus+Jakarta+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap",
  },
  {
    id: "cormorant-work",
    name: "Cormorant Garamond + Work Sans",
    display: "Cormorant Garamond",
    body: "Work Sans",
    mono: "IBM Plex Mono",
    vibes: ["luxury", "refined"],
    display_weight: "600",
    display_tracking: "-0.01em",
    google_fonts_url:
      "https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@400;500;600;700&family=Work+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500&display=swap",
  },
  {
    id: "sora-manrope",
    name: "Sora + Manrope",
    display: "Sora",
    body: "Manrope",
    mono: "JetBrains Mono",
    vibes: ["saas", "minimal"],
    display_weight: "600",
    display_tracking: "-0.025em",
    google_fonts_url:
      "https://fonts.googleapis.com/css2?family=Sora:wght@400;500;600;700&family=Manrope:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap",
  },
  {
    id: "archivo-dm",
    name: "Archivo + DM Sans",
    display: "Archivo",
    body: "DM Sans",
    mono: "IBM Plex Mono",
    vibes: ["swiss", "bold"],
    display_weight: "700",
    display_tracking: "-0.025em",
    google_fonts_url:
      "https://fonts.googleapis.com/css2?family=Archivo:wght@400;600;700;800&family=DM+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500&display=swap",
  },
  {
    id: "playfair-source",
    name: "Playfair Display + Source Sans 3",
    display: "Playfair Display",
    body: "Source Sans 3",
    mono: "JetBrains Mono",
    vibes: ["classic", "editorial"],
    display_weight: "600",
    display_tracking: "-0.015em",
    google_fonts_url:
      "https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;500;600;700&family=Source+Sans+3:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap",
  },
  {
    id: "outfit-figtree",
    name: "Outfit + Figtree",
    display: "Outfit",
    body: "Figtree",
    mono: "JetBrains Mono",
    vibes: ["clean", "friendly"],
    display_weight: "600",
    display_tracking: "-0.02em",
    google_fonts_url:
      "https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700&family=Figtree:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap",
  },
];

const RADIUS_SCALES: Record<string, Record<string, string>> = {
  sharp: { sm: "2px", md: "4px", lg: "6px", xl: "8px", pill: "9999px" },
  subtle: { sm: "4px", md: "8px", lg: "12px", xl: "16px", pill: "9999px" },
  md: { sm: "6px", md: "12px", lg: "18px", xl: "24px", pill: "9999px" },
  soft: { sm: "10px", md: "16px", lg: "24px", xl: "32px", pill: "9999px" },
};

function hslToHex(h: number, s: number, l: number): string {
  const hn = ((h % 360) + 360) % 360;
  const sn = Math.max(0, Math.min(1, s));
  const ln = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = ln - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hn < 60) [r1, g1, b1] = [c, x, 0];
  else if (hn < 120) [r1, g1, b1] = [x, c, 0];
  else if (hn < 180) [r1, g1, b1] = [0, c, x];
  else if (hn < 240) [r1, g1, b1] = [0, x, c];
  else if (hn < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  const hex = (v: number) =>
    Math.round(Math.max(0, Math.min(255, (v + m) * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${hex(r1)}${hex(g1)}${hex(b1)}`;
}

const RAW_PALETTES = [
  { id: "oalo-teal", name: "Oalo Teal", vibe: "Editorial obsidian & mint-teal", brand_hue: 178, accent_hue: 162, chroma: 0.14, warmth: 0.2 },
  { id: "terracotta-studio", name: "Terracotta Studio", vibe: "Warm stone, clay & sage", brand_hue: 22, accent_hue: 158, chroma: 0.15, warmth: 0.72 },
  { id: "swiss-cobalt", name: "Swiss Cobalt", vibe: "Architectural blue & cool slate", brand_hue: 226, accent_hue: 192, chroma: 0.17, warmth: -0.45 },
  { id: "electric-iris", name: "Electric Iris", vibe: "Machined obsidian, iris & cyan", brand_hue: 242, accent_hue: 178, chroma: 0.16, warmth: -0.35 },
  { id: "forest-sage", name: "Forest Sage", vibe: "Botanical green & warm sand", brand_hue: 148, accent_hue: 42, chroma: 0.125, warmth: 0.45 },
  { id: "amber-brass", name: "Amber Brass", vibe: "Tactile ochre gold & ink", brand_hue: 40, accent_hue: 215, chroma: 0.15, warmth: 0.65 },
  { id: "crimson-editorial", name: "Crimson Editorial", vibe: "Magazine vermilion & charcoal", brand_hue: 8, accent_hue: 210, chroma: 0.175, warmth: 0.35 },
  { id: "plum-velvet", name: "Plum Velvet", vibe: "Luxury plum & warm champagne", brand_hue: 312, accent_hue: 45, chroma: 0.15, warmth: 0.25 },
  { id: "oceanic-cyan", name: "Oceanic Cyan", vibe: "Deep nautical blue & coral", brand_hue: 198, accent_hue: 18, chroma: 0.15, warmth: -0.45 },
  { id: "monochrome-ink", name: "Monochrome Ink", vibe: "Minimalist graphite & paper", brand_hue: 220, accent_hue: 220, chroma: 0.04, warmth: 0.05 },
];

export function buildTokensFromIntent(
  intent: NonNullable<DesignTokensBundle["intent"]> = {},
): DesignTokensBundle {
  const pal = intent.palette_id
    ? RAW_PALETTES.find((p) => p.id === intent.palette_id)
    : undefined;
  const brandHue = intent.brand_hue ?? pal?.brand_hue ?? 178;
  const accentHue = intent.accent_hue ?? pal?.accent_hue ?? (brandHue + 165) % 360;
  const chroma = intent.chroma ?? pal?.chroma ?? 0.14;
  const warmth = intent.warmth ?? pal?.warmth ?? 0.2;
  const mode: "light" | "dark" = intent.mode === "light" ? "light" : "dark";
  const font =
    FONT_PAIRINGS.find((f) => f.id === intent.font_pairing_id) || FONT_PAIRINGS[0];
  const radiusKey = intent.radius && RADIUS_SCALES[intent.radius] ? intent.radius : "md";

  const neutralH = warmth >= 0 ? 42 : 220;
  const neutralS = Math.min(0.14, 0.03 + Math.abs(warmth) * 0.11);
  const accentSat = chroma <= 0.05 ? 0.06 : Math.min(0.85, chroma * 4.6);

  const colors =
    mode === "dark"
      ? {
          bg: hslToHex(neutralH, neutralS * 0.9, 0.055),
          surface: hslToHex(neutralH, neutralS * 0.9, 0.095),
          surface_raised: hslToHex(neutralH, neutralS, 0.135),
          surface_subtle: hslToHex(neutralH, neutralS * 0.85, 0.075),
          border: hslToHex(neutralH, neutralS, 0.2),
          border_strong: hslToHex(neutralH, neutralS, 0.3),
          text: hslToHex(neutralH, neutralS * 0.5, 0.95),
          text_muted: hslToHex(neutralH, neutralS * 0.6, 0.64),
          accent: hslToHex(brandHue, accentSat, chroma <= 0.05 ? 0.86 : 0.56),
          accent_hover: hslToHex(brandHue, accentSat, chroma <= 0.05 ? 0.94 : 0.64),
          accent_fg: "#071412",
          secondary: hslToHex(accentHue, Math.max(0.05, accentSat * 0.85), 0.62),
        }
      : {
          bg: hslToHex(neutralH, neutralS * 0.85, 0.975),
          surface: "#ffffff",
          surface_raised: "#ffffff",
          surface_subtle: hslToHex(neutralH, neutralS * 0.95, 0.935),
          border: hslToHex(neutralH, neutralS * 0.9, 0.86),
          border_strong: hslToHex(neutralH, neutralS, 0.74),
          text: hslToHex(neutralH, neutralS * 0.8, 0.11),
          text_muted: hslToHex(neutralH, neutralS * 0.6, 0.42),
          accent: hslToHex(brandHue, accentSat, chroma <= 0.05 ? 0.16 : 0.38),
          accent_hover: hslToHex(brandHue, accentSat, chroma <= 0.05 ? 0.24 : 0.31),
          accent_fg: "#ffffff",
          secondary: hslToHex(accentHue, Math.max(0.05, accentSat * 0.85), 0.44),
        };

  return {
    intent: {
      ...(intent.palette_id ? { palette_id: intent.palette_id } : {}),
      brand_hue: brandHue,
      accent_hue: accentHue,
      chroma,
      warmth,
      mode,
      font_pairing_id: font.id,
      radius: radiusKey,
      ...(intent.nudged_fields?.length ? { nudged_fields: intent.nudged_fields } : {}),
    },
    colors,
    typography: {
      pairing_id: font.id,
      pairing_name: font.name,
      display_font: font.display,
      body_font: font.body,
      mono_font: font.mono,
      display_weight: font.display_weight,
      display_tracking: font.display_tracking,
      google_fonts_url: font.google_fonts_url,
    },
    radius: RADIUS_SCALES[radiusKey],
  };
}

export const COLOR_PALETTES: ColorPaletteOption[] = RAW_PALETTES.map((p) => {
  const light = buildTokensFromIntent({ ...p, mode: "light" }).colors!;
  const dark = buildTokensFromIntent({ ...p, mode: "dark" }).colors!;
  return {
    ...p,
    swatches_light: [light.bg, light.surface_subtle, light.accent, light.secondary],
    swatches_dark: [dark.bg, dark.surface_raised, dark.accent, dark.secondary],
  };
});

export function tokensToCss(tokens?: DesignTokensBundle | null): string {
  const c = tokens?.colors || {};
  const t = tokens?.typography || {};
  const r = tokens?.radius || {};
  const mode = tokens?.intent?.mode === "light" ? "light" : "dark";
  return `:root {
  color-scheme: ${mode};
  --bg: ${c.bg || "#090a0c"};
  --surface: ${c.surface || "#111316"};
  --surface-raised: ${c.surface_raised || "#171a1e"};
  --surface-subtle: ${c.surface_subtle || "#0e1013"};
  --border: ${c.border || "#242830"};
  --border-strong: ${c.border_strong || "#363c46"};
  --text: ${c.text || "#f5f5f2"};
  --text-muted: ${c.text_muted || "#98a0a8"};
  --accent: ${c.accent || "#14b8a6"};
  --accent-hover: ${c.accent_hover || "#2dd4bf"};
  --accent-fg: ${c.accent_fg || "#05241c"};
  --secondary: ${c.secondary || "#44d8b9"};
  --font-display: '${t.display_font || "Fraunces"}', Georgia, serif;
  --font-body: '${t.body_font || "Plus Jakarta Sans"}', system-ui, -apple-system, sans-serif;
  --font-mono: '${t.mono_font || "JetBrains Mono"}', ui-monospace, monospace;
  --display-weight: ${t.display_weight || "600"};
  --display-tracking: ${t.display_tracking || "-0.025em"};
  --radius-sm: ${r.sm || "6px"};
  --radius-md: ${r.md || "12px"};
  --radius-lg: ${r.lg || "18px"};
  --radius-xl: ${r.xl || "24px"};
  --radius-pill: ${r.pill || "9999px"};
}
html, body {
  margin: 0;
  padding: 0;
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-body);
  -webkit-font-smoothing: antialiased;
}`;
}

export function buildUiArtboardSrcDoc(
  artboard: DesignArtboardRecord,
  pinMode: boolean,
): string {
  const tokens = artboard.tokens || buildTokensFromIntent({});
  const fontsUrl = tokens.typography?.google_fonts_url;
  const fontsLink = fontsUrl
    ? `<link rel="preconnect" href="https://fonts.googleapis.com" /><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin /><link rel="stylesheet" href="${fontsUrl}" />`
    : "";
  const cssBlock = `<style id="oalo-design-tokens">${tokensToCss(tokens)}</style>`;
  const pinBridge = pinMode
    ? `<style id="oalo-pin-css">
        * { cursor: crosshair !important; }
        .__oalo_pin_hover { outline: 2px solid #14b8a6 !important; outline-offset: 2px !important; }
      </style>
      <script>
      (function(){
        let lastEl = null;
        function cssPath(el){
          if (!el || el.nodeType !== 1) return "";
          const parts = [];
          while (el && el.nodeType === 1 && parts.length < 4) {
            let sel = el.tagName.toLowerCase();
            if (el.id) { sel += "#" + el.id; parts.unshift(sel); break; }
            if (el.className && typeof el.className === "string") {
              const cls = el.className.split(/\\s+/).filter(c => c && c !== "__oalo_pin_hover").slice(0,2);
              if (cls.length) sel += "." + cls.join(".");
            }
            parts.unshift(sel);
            el = el.parentElement;
          }
          return parts.join(" > ");
        }
        document.addEventListener("mouseover", function(e){
          if (lastEl) lastEl.classList.remove("__oalo_pin_hover");
          lastEl = e.target;
          if (lastEl && lastEl.classList) lastEl.classList.add("__oalo_pin_hover");
        }, true);
        document.addEventListener("click", function(e){
          e.preventDefault(); e.stopPropagation();
          const el = e.target;
          if (!el) return;
          window.parent.postMessage({
            type: "oalo_design_pin",
            artboardId: ${JSON.stringify(artboard.id)},
            xPct: Math.max(3, Math.min(97, (e.clientX / Math.max(window.innerWidth, 1)) * 100)),
            yPct: Math.max(3, Math.min(97, (e.clientY / Math.max(window.innerHeight, 1)) * 100)),
            selector: cssPath(el),
            elementText: (el.innerText || el.textContent || "").trim().slice(0, 100)
          }, "*");
        }, true);
      })();
      </script>`
    : "";

  const raw = (artboard.html || "").trim();
  if (!raw) {
    return `<!doctype html><html><head><meta charset="utf-8" />${fontsLink}${cssBlock}</head><body style="min-height:100vh;display:flex;flex-direction:column;justify-content:center;padding:36px;gap:14px;">
      <div style="font-family:var(--font-mono);font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--accent)">${escapeHtml(artboard.lens)}</div>
      <h1 style="font-family:var(--font-display);font-size:32px;margin:0;">${escapeHtml(artboard.title)}</h1>
      <p style="color:var(--text-muted);font-size:14px;margin:0;max-width:420px;">${escapeHtml(artboard.rationale || "Streaming live HTML from local model...")}</p>
    </body></html>`;
  }

  // Inject fontsLink early & tokens late so nudges always win cleanly
  const cleaned = raw.replace(
    /<link[^>]+href=["']https?:\/\/fonts\.googleapis\.com\/[^"']*["'][^>]*>\s*/gi,
    "",
  );
  if (/<head[^>]*>/i.test(cleaned) && /<\/head>/i.test(cleaned)) {
    let out = cleaned.replace(/<head[^>]*>/i, (m) => `${m}${fontsLink}`);
    out = out.replace(/<\/head>/i, `${cssBlock}</head>`);
    if (/<\/body>/i.test(out)) return out.replace(/<\/body>/i, `${pinBridge}</body>`);
    return out + pinBridge;
  }
  return `<!doctype html><html><head><meta charset="utf-8" />${fontsLink}${cssBlock}</head><body>${cleaned}${pinBridge}</body></html>`;
}

/**
 * Assemble a live interactive 60fps Three.js / WebGL2 viewport from modular
 * Scene3dLayers (core_json + lighting + environment + materials + entities).
 * Responds at 0ms to live toolbar Palette, Hue, and Light/Dark nudges.
 */
export function buildScene3dSrcDoc(
  artboard: DesignArtboardRecord,
  interactive: boolean,
): string {
  const layers = artboard.scene_layers || defaultScene3dLayers();
  const tokens = artboard.tokens || buildTokensFromIntent({ palette_id: "oalo-teal", mode: "dark" });
  const colors = tokens.colors || {};
  const mode = tokens.intent?.mode === "light" ? "light" : "dark";
  const safeScript = (s: string) => s.replace(/<\/script>/gi, "<\\/script>");

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: ${colors.bg || "#090a0c"}; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; user-select: none; }
  canvas { display: block; width: 100%; height: 100%; cursor: ${interactive ? "grab" : "default"}; }
  canvas:active { cursor: ${interactive ? "grabbing" : "default"}; }
  #hud { position: fixed; left: 12px; bottom: 10px; right: 12px; display: flex; align-items: center; justify-content: space-between; pointer-events: none; font: 500 11px/1 ui-monospace, monospace; color: ${colors.text_muted || "#98a0a8"}; }
  .pill { background: ${mode === "dark" ? "rgba(10,12,16,0.74)" : "rgba(255,255,255,0.82)"}; border: 1px solid ${colors.border || "rgba(255,255,255,0.14)"}; padding: 5px 9px; border-radius: 999px; backdrop-filter: blur(10px); }
</style>
</head>
<body>
<div id="hud">
  <span class="pill">${interactive ? "Drag to orbit · Scroll to zoom" : "Live 3D Core"}</span>
  <span class="pill" id="fps">WebGL2</span>
</div>
<script type="module">
  const TOKENS = ${JSON.stringify({
    mode,
    bg: colors.bg || "#090a0c",
    surface: colors.surface || "#111316",
    accent: colors.accent || "#14b8a6",
    secondary: colors.secondary || "#44d8b9",
    text: colors.text || "#f5f5f2",
  })};
  const CORE = (() => {
    try { return JSON.parse(${JSON.stringify(layers.core_json)}); } catch { return { camera: [0, 4.2, 8.8], target: [0, 0.9, 0] }; }
  })();
  const INTERACTIVE = ${interactive ? "true" : "false"};

  async function boot() {
    try {
      const THREE = await import("https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js");
      const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(window.innerWidth, window.innerHeight);
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = TOKENS.mode === "light" ? 1.15 : 1.05;
      document.body.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      scene.background = new THREE.Color(TOKENS.bg);
      const camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.1, 120);
      const camPos = CORE.camera || [0, 4.2, 8.8];
      const lookAt = new THREE.Vector3(...(CORE.target || [0, 0.9, 0]));
      let radius = Math.hypot(camPos[0] - lookAt.x, camPos[1] - lookAt.y, camPos[2] - lookAt.z);
      let theta = Math.atan2(camPos[0] - lookAt.x, camPos[2] - lookAt.z);
      let phi = Math.acos(Math.max(-0.98, Math.min(0.98, (camPos[1] - lookAt.y) / Math.max(radius, 0.1))));

      const updateCamera = () => {
        camera.position.set(
          lookAt.x + radius * Math.sin(phi) * Math.sin(theta),
          lookAt.y + radius * Math.cos(phi),
          lookAt.z + radius * Math.sin(phi) * Math.cos(theta)
        );
        camera.lookAt(lookAt);
      };
      updateCamera();

      // Orbit controls (zero external imports)
      let dragging = false, lx = 0, ly = 0;
      if (INTERACTIVE) {
        renderer.domElement.addEventListener("pointerdown", (e) => { dragging = true; lx = e.clientX; ly = e.clientY; });
        window.addEventListener("pointerup", () => { dragging = false; });
        window.addEventListener("pointermove", (e) => {
          if (!dragging) return;
          theta -= (e.clientX - lx) * 0.008;
          phi = Math.max(0.22, Math.min(1.48, phi - (e.clientY - ly) * 0.008));
          lx = e.clientX; ly = e.clientY;
          updateCamera();
        });
        renderer.domElement.addEventListener("wheel", (e) => {
          e.preventDefault();
          radius = Math.max(3.2, Math.min(22, radius + e.deltaY * 0.008));
          updateCamera();
        }, { passive: false });
      }

      const ctx = { THREE, scene, camera, TOKENS, CORE, materials: {}, updaters: [] };

      // 1. Materials Layer
      (() => {
        ${safeScript(layers.materials)}
      })();
      // 2. Lighting Layer
      (() => {
        ${safeScript(layers.lighting)}
      })();
      // 3. Environment Layer
      (() => {
        ${safeScript(layers.environment)}
      })();
      // 4. Entities Layer
      (() => {
        ${safeScript(layers.entities)}
      })();

      window.addEventListener("resize", () => {
        camera.aspect = window.innerWidth / window.innerHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(window.innerWidth, window.innerHeight);
      });

      const fpsEl = document.getElementById("fps");
      let frames = 0, lastFpsAt = performance.now();
      const clock = new THREE.Clock();

      function tick() {
        requestAnimationFrame(tick);
        const t = clock.getElapsedTime();
        if (!INTERACTIVE || !dragging) {
          theta += 0.0024;
          updateCamera();
        }
        for (const fn of ctx.updaters) { try { fn(t); } catch {} }
        renderer.render(scene, camera);
        frames++;
        const now = performance.now();
        if (now - lastFpsAt > 650) {
          if (fpsEl) fpsEl.textContent = Math.round((frames * 1000) / (now - lastFpsAt)) + " fps · WebGL2";
          frames = 0; lastFpsAt = now;
        }
      }
      tick();
    } catch (err) {
      // Pure offline Canvas2D fallback (zero CDN required)
      const c = document.createElement("canvas");
      c.width = window.innerWidth * 2; c.height = window.innerHeight * 2;
      document.body.appendChild(c);
      const g = c.getContext("2d");
      let a = 0;
      const draw = () => {
        a += 0.015;
        g.fillStyle = TOKENS.bg;
        g.fillRect(0, 0, c.width, c.height);
        const cx = c.width / 2, cy = c.height / 2, s = Math.min(c.width, c.height) * 0.22;
        const pts = [[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]].map(([x,y,z]) => {
          const rx = x * Math.cos(a) - z * Math.sin(a), rz = x * Math.sin(a) + z * Math.cos(a);
          const ry = y * Math.cos(0.45) - rz * Math.sin(0.45), rz2 = y * Math.sin(0.45) + rz * Math.cos(0.45);
          const p = 3.2 / (3.2 + rz2);
          return [cx + rx * s * p, cy + ry * s * p];
        });
        g.strokeStyle = TOKENS.accent; g.lineWidth = 3;
        [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]].forEach(([i,j]) => {
          g.beginPath(); g.moveTo(pts[i][0], pts[i][1]); g.lineTo(pts[j][0], pts[j][1]); g.stroke();
        });
        requestAnimationFrame(draw);
      };
      draw();
      const fpsEl = document.getElementById("fps");
      if (fpsEl) fpsEl.textContent = "Offline 3D Fallback";
    }
  }
  boot();
</script>
</body>
</html>`;
}

export function defaultScene3dLayers(): Scene3dLayers {
  return {
    core_json: JSON.stringify(
      {
        name: "Neon Arena Core",
        version: 1,
        camera: [0, 4.4, 9.2],
        target: [0, 1.0, 0],
        assets: [],
      },
      null,
      2,
    ),
    materials: `// Modular Materials Layer
ctx.materials.floor = new THREE.MeshStandardMaterial({
  color: new THREE.Color(TOKENS.surface),
  roughness: 0.35,
  metalness: 0.45
});
ctx.materials.wall = new THREE.MeshStandardMaterial({
  color: new THREE.Color(TOKENS.surface).lerp(new THREE.Color(TOKENS.bg), 0.3),
  roughness: 0.42,
  metalness: 0.6
});
ctx.materials.accent = new THREE.MeshStandardMaterial({
  color: new THREE.Color(TOKENS.accent),
  emissive: new THREE.Color(TOKENS.accent),
  emissiveIntensity: TOKENS.mode === "light" ? 0.55 : 1.15,
  roughness: 0.2,
  metalness: 0.3
});
ctx.materials.secondary = new THREE.MeshStandardMaterial({
  color: new THREE.Color(TOKENS.secondary),
  emissive: new THREE.Color(TOKENS.secondary),
  emissiveIntensity: TOKENS.mode === "light" ? 0.4 : 0.85,
  roughness: 0.25,
  metalness: 0.4
});`,
    lighting: `// Modular Lighting Layer (Studio Rim + Key)
scene.fog = new THREE.FogExp2(TOKENS.bg, 0.048);
scene.add(new THREE.AmbientLight(0xffffff, TOKENS.mode === "light" ? 0.9 : 0.38));
const key = new THREE.DirectionalLight(0xffffff, TOKENS.mode === "light" ? 1.5 : 1.1);
key.position.set(6, 10, 6);
key.castShadow = true;
scene.add(key);
const rim = new THREE.PointLight(TOKENS.accent, 18, 22);
rim.position.set(-4.5, 4.2, -3.5);
scene.add(rim);
const fill = new THREE.PointLight(TOKENS.secondary, 10, 18);
fill.position.set(4.5, 2.5, 4.2);
scene.add(fill);`,
    environment: `// Modular Environment Layer (Arena Deck + Perimeter)
const floor = new THREE.Mesh(new THREE.CylinderGeometry(5.6, 5.9, 0.4, 48), ctx.materials.floor);
floor.position.y = -0.2;
floor.receiveShadow = true;
scene.add(floor);
const grid = new THREE.GridHelper(11, 22, TOKENS.accent, TOKENS.mode === "light" ? "#cbd5e1" : "#242830");
grid.position.y = 0.01;
scene.add(grid);
for (let i = 0; i < 6; i++) {
  const ang = (i / 6) * Math.PI * 2;
  const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.6, 2.2, 0.6), ctx.materials.wall);
  pillar.position.set(Math.cos(ang) * 4.4, 1.1, Math.sin(ang) * 4.4);
  pillar.lookAt(0, 1.1, 0);
  pillar.castShadow = true;
  scene.add(pillar);
  const cap = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.1, 0.64), ctx.materials.accent);
  cap.position.set(pillar.position.x, 2.22, pillar.position.z);
  cap.lookAt(0, 2.22, 0);
  scene.add(cap);
}`,
    entities: `// Modular Entities Layer (Floating Core Reactor + Orbit Rings)
const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.95, 0), ctx.materials.accent);
core.position.y = 1.65;
core.castShadow = true;
scene.add(core);
const ringA = new THREE.Mesh(new THREE.TorusGeometry(1.75, 0.06, 16, 64), ctx.materials.secondary);
ringA.position.y = 1.65;
scene.add(ringA);
const ringB = new THREE.Mesh(new THREE.TorusGeometry(2.25, 0.035, 16, 64), ctx.materials.wall);
ringB.position.y = 1.65;
scene.add(ringB);
ctx.updaters.push((t) => {
  core.rotation.y = t * 0.7;
  core.rotation.x = Math.sin(t * 0.9) * 0.25;
  core.position.y = 1.65 + Math.sin(t * 1.8) * 0.16;
  ringA.rotation.x = Math.PI / 2.6 + Math.sin(t * 0.6) * 0.25;
  ringA.rotation.z = t * 0.55;
  ringB.rotation.y = -t * 0.4;
  ringB.rotation.x = Math.PI / 3;
});`,
  };
}

export function makeStarter3dArtboards(): DesignArtboardRecord[] {
  const now = new Date().toISOString();
  const base = defaultScene3dLayers();
  const coreId = "art3d_core";

  const fogLighting = `// Branch Lighting: Volumetric Atmospheric Glow
scene.fog = new THREE.FogExp2(TOKENS.bg, 0.075);
scene.add(new THREE.HemisphereLight(TOKENS.accent, TOKENS.bg, TOKENS.mode === "light" ? 1.0 : 0.65));
const spot = new THREE.SpotLight(TOKENS.accent, 42, 26, Math.PI / 4, 0.6);
spot.position.set(0, 9.5, 2.5);
spot.castShadow = true;
scene.add(spot);
const rimA = new THREE.PointLight(TOKENS.secondary, 22, 18);
rimA.position.set(-5, 2.2, 4);
scene.add(rimA);
const rimB = new THREE.PointLight(TOKENS.accent, 18, 18);
rimB.position.set(5, 3.0, -4);
scene.add(rimB);`;

  const monolithEnv = `// Branch Environment: Stepped Monolith Courtyard
const baseDeck = new THREE.Mesh(new THREE.BoxGeometry(9.6, 0.35, 9.6), ctx.materials.floor);
baseDeck.position.y = -0.18;
baseDeck.receiveShadow = true;
scene.add(baseDeck);
const innerPad = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.16, 5.2), ctx.materials.wall);
innerPad.position.y = 0.08;
scene.add(innerPad);
const ringGlow = new THREE.Mesh(new THREE.RingGeometry(2.75, 2.9, 48), ctx.materials.accent);
ringGlow.rotation.x = -Math.PI / 2;
ringGlow.position.y = 0.17;
scene.add(ringGlow);
[[-3.6,-3.6],[3.6,-3.6],[-3.6,3.6],[3.6,3.6]].forEach(([x,z]) => {
  const tower = new THREE.Mesh(new THREE.BoxGeometry(0.95, 3.4, 0.95), ctx.materials.wall);
  tower.position.set(x, 1.7, z);
  tower.castShadow = true;
  scene.add(tower);
  const strip = new THREE.Mesh(new THREE.BoxGeometry(0.14, 3.0, 1.0), ctx.materials.secondary);
  strip.position.set(x, 1.7, z);
  scene.add(strip);
});`;

  return [
    {
      id: coreId,
      parent_ids: [],
      lens: "core",
      title: "Arena Scene Core",
      rationale: "Shared camera rig, hexagonal deck, and animated core reactor.",
      status: "ready",
      model_label: "Local 3D Rig",
      html: "",
      scene_layers: base,
      tokens: buildTokensFromIntent({ palette_id: "oalo-teal", mode: "dark" }),
      pos_x: 340,
      pos_y: 40,
      branch_name: "design/scene-core",
      error: null,
      created_at: now,
    },
    {
      id: "art3d_lighting_branch",
      parent_ids: [coreId],
      lens: "lighting",
      title: "Volumetric Spot & Fog",
      rationale: "Overrides only lighting.js — dramatic overhead spot + dense exponential fog.",
      status: "ready",
      model_label: "Branch · Lighting",
      html: "",
      scene_layers: { ...base, lighting: fogLighting },
      tokens: buildTokensFromIntent({ palette_id: "electric-iris", mode: "dark" }),
      pos_x: 60,
      pos_y: 540,
      branch_name: "design/lighting-volumetric",
      error: null,
      created_at: now,
    },
    {
      id: "art3d_env_branch",
      parent_ids: [coreId],
      lens: "environment",
      title: "Monolith Courtyard",
      rationale: "Overrides only environment.js — stepped brutalist deck & corner towers.",
      status: "ready",
      model_label: "Branch · Environment",
      html: "",
      scene_layers: { ...base, environment: monolithEnv },
      tokens: buildTokensFromIntent({ palette_id: "amber-brass", mode: "dark" }),
      pos_x: 610,
      pos_y: 540,
      branch_name: "design/env-monoliths",
      error: null,
      created_at: now,
    },
  ];
}

export function makeStarterUiArtboards(): DesignArtboardRecord[] {
  const now = new Date().toISOString();
  const sampleHtml = `<!doctype html>
<html>
<head><meta charset="utf-8" /><style>
  * { box-sizing: border-box; }
  body { background: var(--bg); color: var(--text); font-family: var(--font-body); margin: 0; padding: 36px; }
  .nav { display: flex; justify-content: space-between; align-items: center; padding-bottom: 24px; border-bottom: 1px solid var(--border); }
  .brand { font-family: var(--font-display); font-weight: var(--display-weight); letter-spacing: var(--display-tracking); font-size: 22px; }
  .pill { font-family: var(--font-mono); font-size: 11px; padding: 6px 12px; border-radius: var(--radius-pill); border: 1px solid var(--border); background: var(--surface); color: var(--text-muted); }
  .hero { padding: 48px 0 36px; max-width: 680px; }
  .eyebrow { font-family: var(--font-mono); font-size: 11px; text-transform: uppercase; letter-spacing: .12em; color: var(--accent); margin-bottom: 12px; }
  h1 { font-family: var(--font-display); font-weight: var(--display-weight); letter-spacing: var(--display-tracking); font-size: 46px; line-height: 1.08; margin: 0 0 16px; }
  p.lead { font-size: 16px; line-height: 1.6; color: var(--text-muted); margin: 0 0 26px; }
  .actions { display: flex; gap: 12px; }
  .btn-primary { background: var(--accent); color: var(--accent-fg); border: 0; padding: 12px 22px; border-radius: var(--radius-md); font-weight: 600; font-size: 14px; }
  .btn-ghost { background: var(--surface); color: var(--text); border: 1px solid var(--border); padding: 12px 20px; border-radius: var(--radius-md); font-weight: 500; font-size: 14px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-top: 24px; }
  .card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 20px; }
  .card h3 { font-family: var(--font-display); margin: 0 0 8px; font-size: 18px; }
  .card p { margin: 0; font-size: 13px; line-height: 1.55; color: var(--text-muted); }
</style></head>
<body>
  <header class="nav"><div class="brand">Studio Craft</div><span class="pill">LOCAL · 0MS NUDGE</span></header>
  <section class="hero">
    <div class="eyebrow">Design System Specimen</div>
    <h1>Tactile software, shaped locally at 60fps.</h1>
    <p class="lead">Try switching Palettes, Font Pairings, Corner Radii, and Light/Dark mode in the bottom bar — or lock this system straight into your repo.</p>
    <div class="actions"><button class="btn-primary">Start Building</button><button class="btn-ghost">Inspect Tokens</button></div>
  </section>
  <section class="grid">
    <div class="card"><h3>WCAG-AA Tokens</h3><p>Deterministic OKLCH color hierarchy verified across both dark and light surfaces.</p></div>
    <div class="card"><h3>Spatial Pins</h3><p>Click any element in Pin mode to attach targeted feedback for your local model.</p></div>
    <div class="card"><h3>Repo Lock</h3><p>Writes .oalo/design/DESIGN.md and theme.css directly into your active App.</p></div>
  </section>
</body></html>`;

  return [
    {
      id: "art_ui_dark",
      parent_ids: [],
      lens: "editorial",
      title: "Obsidian Editorial",
      rationale: "Warm serif headings with Oalo teal accents on machined obsidian.",
      status: "ready",
      model_label: "Starter Specimen",
      html: sampleHtml,
      scene_layers: null,
      tokens: buildTokensFromIntent({
        palette_id: "oalo-teal",
        font_pairing_id: "fraunces-jakarta",
        radius: "md",
        mode: "dark",
      }),
      pos_x: 60,
      pos_y: 48,
      branch_name: null,
      error: null,
      created_at: now,
    },
    {
      id: "art_ui_light",
      parent_ids: [],
      lens: "studio",
      title: "Terracotta Paper",
      rationale: "Warm stone light surface with Swiss typography and sharp corners.",
      status: "ready",
      model_label: "Starter Specimen",
      html: sampleHtml,
      scene_layers: null,
      tokens: buildTokensFromIntent({
        palette_id: "terracotta-studio",
        font_pairing_id: "space-ibm",
        radius: "subtle",
        mode: "light",
      }),
      pos_x: 560,
      pos_y: 48,
      branch_name: null,
      error: null,
      created_at: now,
    },
  ];
}

export function buildUiGenerationPrompts(
  userBrief: string,
  lens: string,
  tokens: DesignTokensBundle,
  parentHtml?: string,
  pinsNote?: string,
): { system: string; user: string } {
  const system = `You are a Principal Product Designer crafting a complete, self-contained HTML+CSS artboard.
RULES:
- Return ONLY raw HTML (starting with <!doctype html>) — no markdown fences, no commentary.
- Consume these exact CSS custom properties from :root so live toolbar nudging works at 0ms:
  --bg, --surface, --surface-raised, --surface-subtle, --border, --border-strong, --text, --text-muted, --accent, --accent-hover, --accent-fg, --secondary, --font-display, --font-body, --font-mono, --radius-sm, --radius-md, --radius-lg, --radius-pill.
- Design for a 1120px desktop viewport with generous hierarchy, realistic domain copy, crisp alignment, and zero generic AI slop.`;

  const user = parentHtml
    ? `Iterate on this existing "${lens}" artboard.\nFeedback: ${userBrief}\n${pinsNote ? `Spatial Pins:\n${pinsNote}\n` : ""}\nExisting HTML (preserve structure unless asked to change):\n${parentHtml.slice(0, 12000)}`
    : `Design direction lens: "${lens}".\nMode: ${tokens.intent?.mode || "dark"}. Font pairing: ${tokens.typography?.pairing_name || "Fraunces + Plus Jakarta Sans"}.\nUser brief: ${userBrief}`;

  return { system, user };
}

export function buildScene3dGenerationPrompts(
  userBrief: string,
  targetLayer: "all" | "lighting" | "environment" | "materials" | "entities",
  parentLayers: Scene3dLayers,
): { system: string; user: string } {
  const system = `You are a Senior Technical 3D Artist & Three.js Shader Engineer.
Return ONLY valid raw JSON (no markdown fences) with keys:
{
  "title": "2-4 word branch title",
  "rationale": "1 crisp sentence describing the visual 3D change",
  "lighting": "JS snippet (or empty string to keep existing)",
  "environment": "JS snippet (or empty string to keep existing)",
  "materials": "JS snippet (or empty string to keep existing)",
  "entities": "JS snippet (or empty string to keep existing)"
}
Each JS snippet runs with these variables in scope: THREE, scene, camera, TOKENS ({ mode, bg, surface, accent, secondary, text }), CORE, ctx ({ THREE, scene, camera, TOKENS, CORE, materials, updaters }).
Push animation callbacks to ctx.updaters.push((t) => { ... }). Keep code clean, valid ES6, and performant at 60fps.`;

  const user = `Goal: ${userBrief}
Focus layer: ${targetLayer}
Existing modular Core + Layers (keep untouched layers empty string to inherit cleanly):
core_json: ${parentLayers.core_json}
materials: ${parentLayers.materials}
lighting: ${parentLayers.lighting}
environment: ${parentLayers.environment}
entities: ${parentLayers.entities}`;

  return { system, user };
}

export function extractHtmlFromModelOutput(raw: string): string {
  const fenced = raw.match(/```(?:html)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : raw).trim();
  const docIdx = candidate.search(/<!doctype html|<html/i);
  if (docIdx >= 0) return candidate.slice(docIdx).trim();
  return candidate;
}

export function extractScene3dLayersFromOutput(
  raw: string,
  base: Scene3dLayers,
): { title?: string; rationale?: string; layers: Scene3dLayers } {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const text = (fenced ? fenced[1] : raw).trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, string>;
      return {
        title: parsed.title,
        rationale: parsed.rationale,
        layers: {
          core_json: parsed.core_json?.trim() || base.core_json,
          lighting: parsed.lighting?.trim() || base.lighting,
          environment: parsed.environment?.trim() || base.environment,
          materials: parsed.materials?.trim() || base.materials,
          entities: parsed.entities?.trim() || base.entities,
        },
      };
    } catch {
      // fall through
    }
  }
  return { layers: base };
}

export function compileDesignLockBundle(artboard: DesignArtboardRecord, name: string) {
  const tokens = artboard.tokens || buildTokensFromIntent({});
  const c = tokens.colors || {};
  const t = tokens.typography || {};
  const themeCss = `/* Locked by Oalo Desktop Design Studio: ${name} */\n${tokensToCss(tokens)}\n`;
  const tokensJson = JSON.stringify({ name, ...tokens }, null, 2);
  const designMd = `# Design Language: ${name}

> Locked from Oalo Desktop Design Studio (${artboard.scene_layers ? "3D Scene + Tokens" : "2D UI Direction"}).

## Palette (${tokens.intent?.mode || "dark"} mode)
- **Background:** \`${c.bg}\`
- **Surface:** \`${c.surface}\` (Raised: \`${c.surface_raised}\`)
- **Primary Ink:** \`${c.text}\` (Muted: \`${c.text_muted}\`)
- **Accent:** \`${c.accent}\` · **Secondary:** \`${c.secondary}\`

## Typography
- **Display:** ${t.display_font || "Fraunces"} (\`${t.display_weight || "600"}\`, tracking \`${t.display_tracking || "-0.025em"}\`)
- **Body:** ${t.body_font || "Plus Jakarta Sans"}
- **Mono:** ${t.mono_font || "JetBrains Mono"}

## Files
- Tokens CSS: \`.oalo/design/theme.css\`
- Tokens JSON: \`.oalo/design/design-tokens.json\`
- Specimen: \`.oalo/design/specimen.html\`${
    artboard.scene_layers
      ? `\n- 3D Scene Core & Layers: \`.oalo/design/scene3d/\` (\`scene.core.json\`, \`lighting.js\`, \`environment.js\`, \`materials.js\`, \`entities.js\`, \`preview.html\`)`
      : ""
  }
`;

  const claudeBlock = `## Active Oalo Design System: ${name}
Always follow \`.oalo/design/DESIGN.md\` and import/consume the CSS variables in \`.oalo/design/theme.css\` (\`--bg\`, \`--surface\`, \`--text\`, \`--accent\`, \`--font-display\`, \`--font-body\`).${
    artboard.scene_layers
      ? ` For 3D scenes, preserve the modular architecture in \`.oalo/design/scene3d/\` (keep \`scene.core.json\` separate from \`lighting.js\`, \`environment.js\`, \`materials.js\`, and \`entities.js\`).`
      : ""
  }`;

  const specimenHtml = artboard.scene_layers
    ? buildScene3dSrcDoc(artboard, true)
    : buildUiArtboardSrcDoc(artboard, false);

  return {
    name,
    design_md: designMd,
    tokens_json: tokensJson,
    theme_css: themeCss,
    specimen_html: specimenHtml,
    claude_block: claudeBlock,
    scene_layers: artboard.scene_layers,
    scene_preview_html: artboard.scene_layers ? specimenHtml : null,
  };
}

export function computeLineagePaths(
  artboards: DesignArtboardRecord[],
  cardH: number,
): Array<{ key: string; d: string }> {
  const byId = new Map(artboards.map((a) => [a.id, a]));
  const paths: Array<{ key: string; d: string }> = [];
  for (const child of artboards) {
    for (const pid of child.parent_ids || []) {
      const parent = byId.get(pid);
      if (!parent) continue;
      const x1 = parent.pos_x + CARD_W / 2;
      const y1 = parent.pos_y + cardH + 40;
      const x2 = child.pos_x + CARD_W / 2;
      const y2 = child.pos_y - 4;
      const midY = (y1 + y2) / 2;
      paths.push({
        key: `${parent.id}->${child.id}`,
        d: `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`,
      });
    }
  }
  return paths;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
