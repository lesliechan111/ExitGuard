export interface AirportPreset {
  id: string;
  label: string;
  shortLabel: string;
  hint: string;
  domains: string[];
}

/**
 * Optional high-bandwidth services that users can selectively offload to the airport
 * while keeping ALL other overseas traffic locked to the dedicated exit IP by default.
 */
export const AIRPORT_PRESETS: AirportPreset[] = [
  {
    id: 'youtube',
    label: 'YouTube 视频',
    shortLabel: 'YouTube',
    hint: '仅视频流走机场，Google 账号登录与 Gemini 仍走独享出口',
    domains: [
      'youtube.com',
      'youtu.be',
      'googlevideo.com',
      'ytimg.com',
      'ggpht.com',
      'youtube-nocookie.com',
      'youtubei.googleapis.com',
    ],
  },
  {
    id: 'streaming',
    label: '流媒体 (Netflix / TikTok / Twitch)',
    shortLabel: '流媒体',
    hint: 'Netflix、Disney+、Twitch、TikTok、Spotify',
    domains: [
      'netflix.com',
      'nflxvideo.net',
      'nflximg.net',
      'nflxso.net',
      'nflxext.com',
      'disneyplus.com',
      'dssott.com',
      'bamgrid.com',
      'twitch.tv',
      'ttvnw.net',
      'jtvnw.net',
      'tiktok.com',
      'tiktokcdn.com',
      'tiktokv.com',
      'spotify.com',
      'scdn.co',
    ],
  },
  {
    id: 'dev',
    label: '开发与包下载 (GitHub / Docker / npm)',
    shortLabel: 'GitHub/开发包',
    hint: 'GitHub、Docker Hub、npm、PyPI、Crates',
    domains: [
      'github.com',
      'githubusercontent.com',
      'githubassets.com',
      'ghcr.io',
      'docker.io',
      'docker.com',
      'npmjs.org',
      'npmjs.com',
      'pypi.org',
      'pythonhosted.org',
      'crates.io',
    ],
  },
  {
    id: 'models',
    label: '模型权重下载 (HuggingFace / Civitai)',
    shortLabel: 'HuggingFace',
    hint: '大体积开源模型与权重下载走机场',
    domains: ['huggingface.co', 'hf.co', 'civitai.com'],
  },
  {
    id: 'gaming',
    label: '游戏下载 (Steam / Epic)',
    shortLabel: 'Steam/Epic',
    hint: 'Steam、Epic Games 商店与游戏包下载',
    domains: [
      'steampowered.com',
      'steamcommunity.com',
      'steamstatic.com',
      'steamcontent.com',
      'steamserver.net',
      'epicgames.com',
      'unrealengine.com',
    ],
  },
  {
    id: 'telegram',
    label: 'Telegram 网页与媒体',
    shortLabel: 'Telegram',
    hint: 'Telegram 域名资源走机场',
    domains: ['telegram.org', 't.me', 'tdesktop.com', 'telegra.ph', 'telesco.pe'],
  },
];

export function resolveAirportDomains(presetIds: string[] = [], customDomains: string[] = []): string[] {
  const active = new Set(presetIds);
  const out: string[] = [];
  for (const p of AIRPORT_PRESETS) {
    if (active.has(p.id)) out.push(...p.domains);
  }
  for (const d of customDomains) {
    const clean = d.trim().replace(/^\*?\./, '');
    if (clean) out.push(clean);
  }
  return Array.from(new Set(out));
}
