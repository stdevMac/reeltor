/**
 * Draws the media behind the sample listing and the /demo showcase.
 *
 * Everything is original vector art defined in this file, so it can ship in the
 * repository under the project licence. The tours run through the same free
 * Ken-Burns engine agents use, with a bundled CC0 track.
 *
 * Usage: pnpm -F @reeltor/media exec tsx scripts/gen-sample-media.ts [--photos-only]
 */
import { execFile } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { CATALOGUE_AR } from '../../db/src/demo/catalogue-ar';
import { formatMoney } from '@reeltor/listings/money';
import { assemble, FFMPEG_PATH } from '../src/assemble';
import { renderKenBurnsClip } from '../src/ken-burns';
import { beatsFromBpm, getDefaultTrackForVibe, localMusicAssetPath } from '../src/music';
import { renderOverlayPng } from '../src/overlay';

const run = promisify(execFile);
const OUT = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../apps/web/public/samples/demo',
);
const W = 1600;
const H = 1200;
const FLOOR = 880;

interface Palette {
  wall: string;
  wallDark: string;
  floor: string;
  floorDark: string;
  fabric: string;
  fabricDark: string;
  accent: string;
  wood: string;
  woodDark: string;
  skyTop: string;
  skyLow: string;
}

const PALETTES: Record<string, Palette> = {
  'demo-palermo-soho-loft': {
    wall: '#e9dfd1', wallDark: '#d6c8b4', floor: '#b98d62', floorDark: '#97704a',
    fabric: '#5f7a72', fabricDark: '#48605a', accent: '#d98f4e', wood: '#8a5f3d',
    woodDark: '#63422a', skyTop: '#8fbcd4', skyLow: '#f3dcc0',
  },
  'demo-recoleta-clasico': {
    wall: '#dfe3e0', wallDark: '#c6cdc8', floor: '#8c5e3c', floorDark: '#6b4529',
    fabric: '#7c3f46', fabricDark: '#5d2d34', accent: '#c9a55a', wood: '#5a3a26',
    woodDark: '#3e2718', skyTop: '#9bb9d6', skyLow: '#efe3d3',
  },
  'demo-belgrano-r-casa': {
    wall: '#f0e9dc', wallDark: '#ddd2bf', floor: '#c7a77c', floorDark: '#a5865d',
    fabric: '#41617e', fabricDark: '#2f4960', accent: '#c96f4a', wood: '#9c7148',
    woodDark: '#745231', skyTop: '#7fb2d8', skyLow: '#e6f0ee',
  },
  'demo-palermo-hollywood-alquiler': {
    wall: '#e4e0ea', wallDark: '#cdc7d8', floor: '#a69a8f', floorDark: '#857a70',
    fabric: '#c08a3e', fabricDark: '#96692b', accent: '#5e8f8a', wood: '#73604f',
    woodDark: '#524437', skyTop: '#a4a3cf', skyLow: '#f6d3c0',
  },
  'demo-villa-crespo-ph': {
    wall: '#ead9cc', wallDark: '#d5bfae', floor: '#9b5f45', floorDark: '#7a4731',
    fabric: '#4c6b4f', fabricDark: '#38513b', accent: '#e0b04c', wood: '#7b5234',
    woodDark: '#573822', skyTop: '#84c0c8', skyLow: '#f7e6c8',
  },
};

type Scene = 'living' | 'kitchen' | 'bedroom' | 'bathroom' | 'terrace' | 'facade' | 'dining';

/** Same order as the catalogue's photo-1..n. */
const SCENES: Record<string, Scene[]> = {
  'demo-palermo-soho-loft': ['living', 'kitchen', 'bedroom', 'terrace', 'bathroom'],
  'demo-recoleta-clasico': ['living', 'dining', 'bedroom', 'kitchen', 'bathroom'],
  'demo-belgrano-r-casa': ['facade', 'living', 'kitchen', 'bedroom', 'dining'],
  'demo-palermo-hollywood-alquiler': ['living', 'bedroom', 'kitchen', 'terrace'],
  'demo-villa-crespo-ph': ['terrace', 'living', 'kitchen', 'bedroom'],
};

const rect = (x: number, y: number, w: number, h: number, fill: string, extra = '') =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" ${extra}/>`;

function skyline(x: number, base: number, width: number, fill: string, seed: number): string {
  let out = '';
  let at = x;
  let i = seed;
  while (at < x + width) {
    const w = Math.min(46 + ((i * 37) % 52), x + width - at);
    const h = 60 + ((i * 53) % 150);
    out += rect(at, base - h, w, h, fill);
    at += w + 6;
    i += 1;
  }
  return out;
}

function windowPane(x: number, y: number, w: number, h: number, p: Palette, seed: number): string {
  const id = `clip${x}${y}`;
  return `
    <clipPath id="${id}"><rect x="${x}" y="${y}" width="${w}" height="${h}"/></clipPath>
    ${rect(x - 16, y - 16, w + 32, h + 32, '#fbf8f2')}
    <g clip-path="url(#${id})">
      ${rect(x, y, w, h, 'url(#sky)')}
      <circle cx="${x + w * 0.72}" cy="${y + h * 0.3}" r="46" fill="#fff6df" opacity=".85"/>
      <g opacity=".45">${skyline(x, y + h, w, p.skyTop, seed)}</g>
      <g opacity=".55">${skyline(x - 20, y + h + 60, w + 40, p.fabricDark, seed + 5)}</g>
    </g>
    ${rect(x + w / 2 - 5, y, 10, h, '#fbf8f2')}
    ${rect(x, y + h * 0.38, w, 8, '#fbf8f2')}
    ${rect(x - 28, y + h + 16, w + 56, 18, '#f4efe5')}`;
}

function room(p: Palette): string {
  const planks = Array.from({ length: 13 }, (_, i) => {
    const top = i * 134 - 4;
    const bottom = (i - 6) * 210 + W / 2;
    return `<line x1="${top}" y1="${FLOOR}" x2="${bottom}" y2="${H}" stroke="${p.floorDark}" stroke-width="3" opacity=".5"/>`;
  }).join('');
  return `
    ${rect(0, 0, W, FLOOR, 'url(#wall)')}
    ${rect(0, FLOOR, W, H - FLOOR, 'url(#floor)')}
    ${planks}
    ${rect(0, FLOOR - 26, W, 26, '#fbf8f2')}`;
}

const shadow = (cx: number, cy: number, rx: number, ry = 22) =>
  `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="#1c140d" opacity=".2"/>`;

function plant(x: number, base: number, p: Palette, scale = 1): string {
  const leaf = (dx: number, dy: number, rot: number) =>
    `<ellipse cx="${dx}" cy="${dy}" rx="24" ry="88" fill="${rot % 2 ? '#4d7350' : '#5f8a61'}" transform="rotate(${rot} ${dx} ${dy + 80})"/>`;
  return `<g transform="translate(${x} ${base}) scale(${scale})">
    ${shadow(0, 0, 80, 14)}
    ${[-52, -29, -8, 15, 36, 57].map((r) => leaf(0, -220, r)).join('')}
    <path d="M-58 -124 H58 L42 0 H-42 Z" fill="${p.accent}"/>
    ${rect(-64, -136, 128, 22, p.accent, 'rx="6"')}
  </g>`;
}

const lamp = (x: number, drop: number, p: Palette) => `
  ${rect(x - 2, 0, 4, drop, '#3a3029')}
  <ellipse cx="${x}" cy="${drop + 64}" rx="150" ry="70" fill="#fff1cf" opacity=".28"/>
  <path d="M${x - 62} ${drop + 58} Q${x} ${drop - 34} ${x + 62} ${drop + 58} Z" fill="${p.accent}"/>`;

const frame = (x: number, y: number, w: number, h: number, p: Palette) => `
  ${rect(x, y, w, h, p.woodDark)}${rect(x + 12, y + 12, w - 24, h - 24, '#fbf6ec')}
  <circle cx="${x + w * 0.42}" cy="${y + h * 0.44}" r="${w * 0.17}" fill="${p.accent}"/>
  <path d="M${x + 12} ${y + h - 12} L${x + w * 0.45} ${y + h * 0.56} L${x + w - 12} ${y + h - 12} Z" fill="${p.fabric}"/>`;

const SCENE_ART: Record<Scene, (p: Palette) => string> = {
  living: (p) => `${room(p)}
    ${windowPane(120, 150, 470, 500, p, 3)}
    ${frame(800, 210, 200, 250, p)}${frame(1040, 250, 160, 200, p)}
    ${lamp(1370, 190, p)}
    <ellipse cx="850" cy="1080" rx="620" ry="92" fill="${p.accent}" opacity=".35"/>
    <ellipse cx="850" cy="1080" rx="540" ry="74" fill="#f6eee0" opacity=".6"/>
    ${shadow(980, 1008, 430)}
    ${rect(590, 640, 780, 230, p.fabric, 'rx="34"')}
    ${rect(640, 660, 330, 190, p.fabricDark, 'rx="22" opacity=".45"')}
    ${rect(990, 660, 330, 190, p.fabricDark, 'rx="22" opacity=".45"')}
    ${rect(560, 760, 110, 220, p.fabricDark, 'rx="30"')}${rect(1290, 760, 110, 220, p.fabricDark, 'rx="30"')}
    ${rect(640, 830, 680, 140, p.fabric, 'rx="26"')}
    ${rect(700, 720, 130, 120, p.accent, 'rx="18" transform="rotate(-8 765 780)"')}
    ${rect(1130, 724, 124, 114, '#f2e7d5', 'rx="18" transform="rotate(7 1190 780)"')}
    ${shadow(800, 1112, 230, 16)}
    ${rect(600, 1010, 400, 28, p.wood, 'rx="12"')}
    ${rect(640, 1036, 18, 74, p.woodDark)}${rect(942, 1036, 18, 74, p.woodDark)}
    ${rect(720, 976, 120, 34, '#fbf6ec', 'rx="4"')}${rect(734, 958, 100, 20, p.fabricDark, 'rx="4"')}
    ${plant(1490, 1010, p, 1.25)}${plant(420, 960, p, 0.85)}`,
  kitchen: (p) => `${room(p)}
    ${windowPane(610, 170, 380, 300, p, 8)}
    ${rect(80, 120, 440, 270, p.fabric, 'rx="6"')}${rect(296, 120, 6, 270, p.fabricDark)}
    ${rect(1080, 120, 440, 270, p.fabric, 'rx="6"')}${rect(1296, 120, 6, 270, p.fabricDark)}
    ${Array.from({ length: 24 }, (_, i) => rect(80 + (i % 12) * 121, 500 + Math.floor(i / 12) * 62, 116, 57, '#fbf6ec', 'opacity=".8"')).join('')}
    ${rect(60, 640, 1480, 34, '#f7f2e8')}
    ${rect(80, 674, 1440, 220, p.fabric)}
    ${[320, 560, 800, 1040, 1280].map((x) => rect(x, 674, 5, 220, p.fabricDark)).join('')}
    ${[180, 420, 660, 900, 1140, 1380].map((x) => rect(x, 706, 60, 8, p.accent, 'rx="4"')).join('')}
    <path d="M790 640 V560 Q790 520 836 520 Q876 520 876 566" stroke="#8b8378" stroke-width="13" fill="none"/>
    ${rect(1180, 570, 84, 70, p.accent, 'rx="8"')}${rect(1284, 590, 62, 50, '#fbf6ec', 'rx="8"')}
    ${rect(210, 520, 26, 120, p.wood, 'rx="8"')}${rect(250, 552, 26, 88, p.woodDark, 'rx="8"')}
    ${lamp(560, 230, p)}${lamp(1040, 230, p)}
    ${shadow(800, 1168, 600)}
    ${rect(230, 900, 1140, 38, '#fbf6ec', 'rx="8"')}${rect(280, 938, 1040, 226, p.wood)}
    ${[450, 620, 790, 960, 1130].map((x) => rect(x, 938, 5, 226, p.woodDark)).join('')}
    <ellipse cx="800" cy="892" rx="118" ry="26" fill="${p.accent}"/>
    <circle cx="764" cy="862" r="30" fill="#d9863f"/><circle cx="816" cy="856" r="32" fill="#e2a24b"/><circle cx="862" cy="868" r="26" fill="#86a457"/>
    ${plant(1450, 900, p, 0.8)}`,
  bedroom: (p) => `${room(p)}
    ${windowPane(1010, 150, 430, 520, p, 12)}
    <path d="M970 110 Q1040 420 985 800 H910 V110 Z" fill="${p.accent}" opacity=".75"/>
    <path d="M1480 110 Q1410 420 1465 800 H1540 V110 Z" fill="${p.accent}" opacity=".75"/>
    ${rect(890, 96, 670, 16, p.woodDark, 'rx="8"')}
    ${frame(330, 150, 150, 190, p)}${frame(510, 150, 150, 190, p)}
    ${shadow(520, 1120, 480)}
    ${rect(150, 470, 700, 380, p.wood, 'rx="28"')}
    ${rect(130, 700, 740, 400, '#fbf6ec', 'rx="30"')}
    ${rect(200, 620, 270, 150, '#ffffff', 'rx="38"')}${rect(520, 620, 270, 150, '#ffffff', 'rx="38"')}
    ${rect(330, 676, 330, 110, p.accent, 'rx="30"')}
    <path d="M130 850 Q500 790 870 850 V1070 Q870 1100 840 1100 H160 Q130 1100 130 1070 Z" fill="${p.fabric}"/>
    <path d="M130 850 Q500 790 870 850 V900 Q500 842 130 900 Z" fill="${p.fabricDark}" opacity=".6"/>
    ${rect(900, 830, 150, 170, p.wood, 'rx="8"')}${rect(914, 850, 122, 56, p.woodDark, 'rx="4"')}
    ${rect(966, 742, 18, 88, p.woodDark)}
    <ellipse cx="975" cy="730" rx="130" ry="84" fill="#fff1cf" opacity=".35"/>
    <path d="M922 762 L946 676 H1004 L1028 762 Z" fill="#fff4da"/>
    ${plant(1330, 1040, p, 1.3)}`,
  bathroom: (p) => `
    ${rect(0, 0, W, FLOOR, 'url(#wall)')}
    ${Array.from({ length: 84 }, (_, i) => rect((i % 14) * 116, 330 + Math.floor(i / 14) * 92, 112, 88, p.fabric, `opacity="${0.3 + ((i * 7) % 5) * 0.06}"`)).join('')}
    ${rect(0, FLOOR, W, H - FLOOR, 'url(#floor)')}
    ${Array.from({ length: 9 }, (_, i) => `<line x1="${i * 200}" y1="${FLOOR}" x2="${(i - 4) * 300 + 800}" y2="${H}" stroke="${p.floorDark}" stroke-width="4" opacity=".5"/>`).join('')}
    ${windowPane(1090, 130, 330, 260, p, 17)}
    <circle cx="420" cy="380" r="190" fill="${p.accent}"/><circle cx="420" cy="380" r="172" fill="url(#mirror)"/>
    <path d="M300 460 L470 240" stroke="#fff" stroke-width="18" opacity=".5"/>
    ${shadow(420, 1010, 330)}
    ${rect(130, 690, 580, 34, '#fbf6ec', 'rx="8"')}${rect(150, 724, 540, 250, p.wood, 'rx="6"')}
    ${rect(416, 724, 6, 250, p.woodDark)}${rect(330, 780, 60, 8, p.accent, 'rx="4"')}${rect(448, 780, 60, 8, p.accent, 'rx="4"')}
    <path d="M300 640 H540 Q534 694 480 694 H360 Q306 694 300 640 Z" fill="#ffffff"/>
    <path d="M420 640 V596 Q420 578 440 578 H462" stroke="${p.accent}" stroke-width="13" fill="none"/>
    ${rect(600, 610, 40, 80, p.fabricDark, 'rx="8"')}
    ${shadow(1130, 1064, 420)}
    <path d="M780 760 H1490 Q1482 1040 1330 1040 H940 Q788 1040 780 760 Z" fill="#ffffff"/>
    <path d="M780 760 H1490 L1487 800 H783 Z" fill="#e9e4da"/>
    <path d="M1390 760 V640 Q1390 606 1350 606 H1322 V636" stroke="${p.accent}" stroke-width="15" fill="none"/>
    ${rect(850, 744, 150, 180, p.accent, 'rx="10" opacity=".9"')}
    ${plant(1520, 1100, p, 0.95)}`,
  terrace: (p) => `
    ${rect(0, 0, W, H, 'url(#sky)')}
    <circle cx="1180" cy="330" r="104" fill="#fff3d6" opacity=".9"/>
    <g opacity=".4">${skyline(-10, 760, W + 40, p.skyTop, 4)}</g>
    <g opacity=".6">${skyline(-40, 850, W + 80, p.fabricDark, 11)}</g>
    <g opacity=".85">${skyline(-10, 960, W + 40, p.fabric, 23)}</g>
    ${rect(0, 830, W, 14, p.woodDark)}
    ${Array.from({ length: 41 }, (_, i) => rect(i * 40, 844, 7, 130, p.woodDark)).join('')}
    ${rect(0, 966, W, H - 966, 'url(#floor)')}
    ${Array.from({ length: 6 }, (_, i) => rect(0, 1000 + i * 40, W, 4, p.floorDark, 'opacity=".5"')).join('')}
    <path d="M0 120 Q400 250 800 150 T1600 130" stroke="#3a3029" stroke-width="5" fill="none"/>
    ${[110, 300, 490, 690, 880, 1080, 1280, 1480].map((x, i) => `<circle cx="${x}" cy="${[162, 196, 210, 180, 146, 134, 146, 142][i]}" r="40" fill="#fff1cf" opacity=".4"/><circle cx="${x}" cy="${[162, 196, 210, 180, 146, 134, 146, 142][i]}" r="14" fill="#fff4da"/>`).join('')}
    ${shadow(520, 1130, 270)}
    ${rect(290, 760, 440, 190, p.fabric, 'rx="30"')}${rect(270, 900, 480, 130, p.fabricDark, 'rx="26"')}
    ${rect(300, 1028, 26, 96, p.woodDark)}${rect(696, 1028, 26, 96, p.woodDark)}
    ${rect(350, 810, 130, 110, p.accent, 'rx="20" transform="rotate(-7 415 865)"')}
    ${shadow(980, 1140, 160, 18)}
    <ellipse cx="980" cy="990" rx="160" ry="32" fill="${p.wood}"/>${rect(968, 1000, 24, 130, p.woodDark)}
    ${rect(930, 914, 36, 70, '#fbf6ec', 'rx="8"')}${rect(996, 926, 36, 58, p.accent, 'rx="8"')}
    ${plant(1370, 1120, p, 1.6)}${plant(130, 1140, p, 1.35)}`,
  dining: (p) => `${room(p)}
    ${windowPane(560, 140, 480, 420, p, 21)}
    ${frame(170, 210, 230, 290, p)}${frame(1210, 210, 230, 290, p)}
    ${lamp(660, 330, p)}${lamp(940, 330, p)}
    <ellipse cx="800" cy="1100" rx="640" ry="86" fill="${p.accent}" opacity=".3"/>
    ${[330, 560, 900, 1130].map((x) => `${rect(x, 640, 150, 240, p.fabric, 'rx="30"')}${rect(x + 18, 666, 114, 150, p.fabricDark, 'rx="20" opacity=".5"')}`).join('')}
    ${shadow(800, 1140, 560)}
    ${rect(220, 820, 1160, 46, p.wood, 'rx="16"')}
    ${rect(300, 866, 34, 260, p.woodDark)}${rect(1266, 866, 34, 260, p.woodDark)}
    ${[420, 640, 960, 1180].map((x) => `<ellipse cx="${x}" cy="826" rx="74" ry="13" fill="#fbf6ec"/><ellipse cx="${x}" cy="823" rx="44" ry="8" fill="${p.accent}" opacity=".6"/>`).join('')}
    <g transform="translate(800 822) scale(.62)">
      ${[-40, -18, 6, 28, 46].map((r) => `<ellipse cx="0" cy="-230" rx="20" ry="90" fill="${r % 4 ? '#5f8a61' : '#4d7350'}" transform="rotate(${r} 0 -120)"/>`).join('')}
      <path d="M-46 -150 H46 L34 0 H-34 Z" fill="#fbf6ec"/>
    </g>
    ${rect(400, 880, 190, 40, p.fabric, 'rx="16"')}${rect(1010, 880, 190, 40, p.fabric, 'rx="16"')}
    ${[416, 560, 1026, 1170].map((x) => rect(x, 918, 16, 190, p.woodDark)).join('')}
    ${plant(1500, 960, p, 1.05)}`,
  facade: (p) => `
    ${rect(0, 0, W, H, 'url(#sky)')}
    <circle cx="1330" cy="230" r="84" fill="#fff3d6" opacity=".9"/>
    <g fill="#ffffff" opacity=".7"><ellipse cx="300" cy="230" rx="150" ry="38"/><ellipse cx="390" cy="200" rx="100" ry="40"/><ellipse cx="1010" cy="170" rx="130" ry="32"/></g>
    <g opacity=".35">${skyline(-10, 900, W + 40, p.skyTop, 9)}</g>
    ${rect(0, 900, W, 300, '#7f9c63')}${rect(0, 900, W, 16, '#6b8752')}
    <g><rect x="80" y="620" width="36" height="300" fill="${p.woodDark}"/><circle cx="98" cy="520" r="170" fill="#5f8a61"/><circle cx="30" cy="600" r="110" fill="#4d7350"/><circle cx="190" cy="610" r="100" fill="#6d9a6b"/></g>
    ${rect(330, 470, 880, 450, p.wall)}${rect(1010, 560, 330, 360, p.wallDark)}
    <path d="M280 490 L770 210 L1260 490 Z" fill="${p.accent}"/><path d="M280 490 L770 210 L1260 490 H1200 L770 246 L340 490 Z" fill="${p.woodDark}" opacity=".35"/>
    ${rect(1000, 540, 370, 30, p.woodDark)}
    ${windowPane(420, 580, 200, 180, p, 2)}${windowPane(900, 580, 80, 180, p, 6)}${windowPane(1090, 640, 180, 150, p, 14)}
    ${rect(690, 620, 160, 300, p.woodDark, 'rx="6"')}${rect(704, 634, 132, 286, p.wood, 'rx="4"')}
    <circle cx="814" cy="784" r="10" fill="${p.accent}"/>
    ${rect(660, 590, 220, 24, '#fbf6ec')}
    <path d="M690 920 H850 L1010 1200 H530 Z" fill="${p.wallDark}"/><path d="M690 920 H850 L866 948 H674 Z" fill="#fbf6ec" opacity=".6"/>
    ${plant(610, 940, p, 0.75)}${plant(930, 940, p, 0.75)}
    ${[380, 470, 1060, 1160, 1260, 1360].map((x, i) => `<circle cx="${x}" cy="${930 + (i % 2) * 10}" r="${44 + (i % 3) * 8}" fill="${i % 2 ? '#5f8a61' : '#6d9a6b'}"/>`).join('')}
    <circle cx="1530" cy="640" r="150" fill="#5f8a61"/>${rect(1514, 740, 30, 190, p.woodDark)}`,
};

function sceneSvg(scene: Scene, p: Palette): string {
  const gradient = (id: string, from: string, to: string) =>
    `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <defs>
      ${gradient('wall', p.wall, p.wallDark)}${gradient('floor', p.floor, p.floorDark)}
      ${gradient('sky', p.skyTop, p.skyLow)}${gradient('mirror', '#f5f8f7', p.wallDark)}
      <linearGradient id="light" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff4dc" stop-opacity=".3"/><stop offset=".6" stop-color="#fff4dc" stop-opacity="0"/><stop offset="1" stop-color="#20160e" stop-opacity=".2"/></linearGradient>
    </defs>
    ${SCENE_ART[scene](p)}
    ${rect(0, 0, W, H, 'url(#light)')}
  </svg>`;
}

async function main(): Promise<void> {
  const photosOnly = process.argv.includes('--photos-only');
  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });

  await sharp(
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">
      <rect width="512" height="512" fill="#5f7a72"/>
      <path d="M70 512 Q80 350 256 350 Q432 350 442 512 Z" fill="#e9dfd1"/>
      <circle cx="256" cy="220" r="104" fill="#e2b48c"/>
      <path d="M148 226 Q140 96 256 96 Q372 96 364 226 Q340 160 256 166 Q172 160 148 226 Z" fill="#4a3324"/>
    </svg>`),
  )
    .png({ palette: true })
    .toFile(join(OUT, 'agent-avatar.png'));

  for (const listing of CATALOGUE_AR.listings) {
    const palette = PALETTES[listing.slug];
    const scenes = SCENES[listing.slug];
    if (!palette || scenes?.length !== listing.photos.length) {
      throw new Error(`no artwork defined for ${listing.slug}`);
    }
    const dir = join(OUT, listing.slug);
    await mkdir(dir, { recursive: true });
    const photos: Buffer[] = [];
    for (const [i, scene] of scenes.entries()) {
      const photo = await sharp(Buffer.from(sceneSvg(scene, palette)))
        .jpeg({ quality: 82, mozjpeg: true })
        .toBuffer();
      photos.push(photo);
      await sharp(photo).toFile(join(dir, `photo-${i + 1}.jpg`));
    }
    console.log(`${listing.slug}: ${photos.length} photos`);
    if (photosOnly) continue;

    const clips = await Promise.all(
      photos.map((photoBuffer, clipIndex) =>
        renderKenBurnsClip({ photoBuffer, clipIndex, durationSeconds: 3 }),
      ),
    );
    const track = getDefaultTrackForVibe('cinematic')!;
    for (const [lang, locale] of [['es', 'es-AR'], ['en', 'en'], ['pt', 'pt-BR']] as const) {
      const overlay = await renderOverlayPng(
        {
          address: listing.copy[locale].addressPublicPart,
          price: formatMoney(listing.priceCents, listing.currency, locale),
          beds: listing.beds,
          baths: listing.baths,
          sqm: listing.m2,
        },
        { lang },
      );
      const { master16x9Path } = await assemble({
        clipPaths: clips.map((c) => c.localPath),
        overlayPng: overlay,
        overlayForAspect: { '16:9': overlay },
        musicMp3: localMusicAssetPath(track.id),
        beatTimestamps: beatsFromBpm(track.bpm, track.durationSeconds),
        agentCard: { displayName: 'Demo', email: 'demo@example.com' },
        lang,
        generative: false,
      });
      await run(FFMPEG_PATH, [
        '-y', '-v', 'error', '-i', master16x9Path, '-vf', 'scale=960:540',
        '-c:v', 'libx264', '-preset', 'slow', '-crf', '27', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '96k', '-map_metadata', '-1', '-movflags', '+faststart',
        join(dir, `${lang}.mp4`),
      ]);
      console.log(`${listing.slug}: ${lang}.mp4`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
