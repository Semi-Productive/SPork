#!/usr/bin/env node
'use strict';

/**
 * Renders SPork's app icon from build/spork-icon.png into every PNG and ICO the
 * desktop, web and Android builds use. Run it after replacing the PNG; see
 * "Change the icon" in docs/spork-releases.md.
 *
 * build/spork-icon.png is the icon's tile: a square of at least 1024px,
 * transparent outside its rounded corners. Desktop and web icons and Android's
 * legacy square icon are the tile. Android's adaptive icon and the iOS bookmark
 * icon get their shape from the system, so they use the dark inside of the tile
 * instead, extended past its edges and centred on the glyph; Android's legacy
 * round icon is a circle of the same. INSIDE and GLYPH are measured on the
 * current artwork: measure them again for a new one. The script stops before
 * writing anything if the glyph would reach past Android's safe circle.
 *
 * Not covered: the macOS icon, until SPork has a Mac build (build/icon-mac.svg
 * still holds the old orange spork), and the store and iOS app icons, which are
 * still upstream's.
 */

const { mkdirSync, writeFileSync } = require('node:fs');
const { dirname, join } = require('node:path');
const { loadSharp } = require('./generate-mac-icon');

const ROOT = join(__dirname, '..');
const MASTER = join(ROOT, 'build', 'spork-icon.png');

// In pixels of a 1024px master: the dark inside of the tile, clear of its light
// border, and the smallest circle round the glyph's strokes.
const INSIDE = { inset: 16, radius: 215 };
const GLYPH = { x: 577, y: 516, radius: 440 };

// Android masks a 108dp layer to the launcher's shape and shows about its middle
// 72dp; only the middle 66dp circle is never cut off, so the glyph goes there.
const LAYER_DP = 108;
const VISIBLE_DP = 72;
const SAFE_DP = 66;
const LEGACY_LAUNCHER_DP = 48;
const ANDROID_DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
const ANDROID_RES = 'android/app/src/spork/res';

const TILE_PNGS = [
  ['build/icon.png', 512],
  ['build/512x512.png', 512],
  ...[16, 24, 32, 48, 64, 128, 256, 300, 512, 1024, 1080].map((size) => [
    `build/icons/${size}x${size}.png`,
    size,
  ]),
  ['electron/assets/icons/icon_256x256.png', 256],
  ...[16, 32, 192].map((size) => [`src/assets/icons/favicon-${size}x${size}.png`, size]),
  ...[72, 96, 128, 144, 192, 512].map((size) => [
    `src/assets/icons/icon-${size}x${size}.png`,
    size,
  ]),
  ['src/assets/icons/mstile-150x150.png', 270],
  // For launchers without adaptive icons (Android 7.1 and older).
  ...Object.entries(ANDROID_DENSITIES).map(([density, scale]) => [
    `${ANDROID_RES}/mipmap-${density}/ic_launcher.png`,
    LEGACY_LAUNCHER_DP * scale,
  ]),
];

const write = (path, data) => {
  const target = join(ROOT, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, data);
  console.log(`Generated ${path}`);
};

/** An ICO file that holds PNG images, which every supported browser reads. */
const buildIco = (images) => {
  const HEADER_SIZE = 6;
  const ENTRY_SIZE = 16;
  const header = Buffer.alloc(HEADER_SIZE + ENTRY_SIZE * images.length);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, index) => {
    const entry = HEADER_SIZE + ENTRY_SIZE * index;
    header.writeUInt8(size, entry);
    header.writeUInt8(size, entry + 1);
    header.writeUInt16LE(1, entry + 4); // colour planes
    header.writeUInt16LE(32, entry + 6); // bits per pixel
    header.writeUInt32LE(data.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map(({ data }) => data)]);
};

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

/**
 * Makes what the strokes enclose, such as the fork's darker bowl, solid in an
 * RGBA square: anything the outside can't reach without crossing a stroke.
 */
const fillEnclosed = (pixels, size) => {
  const reached = new Uint8Array(size * size);
  const queue = new Int32Array(size * size);
  let length = 0;
  const visit = (index) => {
    if (!reached[index] && pixels[index * 4 + 3] < 128) {
      reached[index] = 1;
      queue[length++] = index;
    }
  };
  for (let i = 0; i < size; i++) {
    visit(i);
    visit((size - 1) * size + i);
    visit(i * size);
    visit(i * size + size - 1);
  }
  while (length > 0) {
    const index = queue[--length];
    const x = index % size;
    if (x > 0) visit(index - 1);
    if (x < size - 1) visit(index + 1);
    if (index >= size) visit(index - size);
    if (index < size * (size - 1)) visit(index + size);
  }
  for (let index = 0; index < size * size; index++) {
    if (!reached[index]) pixels[index * 4 + 3] = 255;
  }
};

/**
 * Android's 108dp layer, in master pixels: the inside of the tile, centred on
 * the glyph. Past the inside's edge, each pixel repeats the nearest one inside,
 * so the colours run on smoothly. `glyph` is white where the strokes are and
 * transparent elsewhere, for Android's single-colour themed icons.
 */
const renderLayer = async (sharp) => {
  const { data, info } = await sharp(MASTER)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  // Blurred, so repeating one pixel doesn't smear its noise into streaks.
  const smooth = await sharp(MASTER).ensureAlpha().blur(2).raw().toBuffer();
  const scale = info.width / 1024;
  const size = Math.round((LAYER_DP / SAFE_DP) * 2 * GLYPH.radius * scale);
  const left = Math.round(GLYPH.x * scale - size / 2);
  const top = Math.round(GLYPH.y * scale - size / 2);
  const middle = info.width / 2;
  const straight = middle - (INSIDE.inset + INSIDE.radius) * scale;
  const radius = INSIDE.radius * scale;
  const feather = 4 * scale;
  const offsetOf = (x, y) =>
    (clamp(Math.floor(y), 0, info.height - 1) * info.width +
      clamp(Math.floor(x), 0, info.width - 1)) *
    4;

  const colour = Buffer.alloc(size * size * 4);
  const glyph = Buffer.alloc(size * size * 4, 255);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sourceX = left + x + 0.5;
      const sourceY = top + y + 0.5;
      // The nearest point of the inside's rounded square, and how far in it is.
      const cornerX = clamp(sourceX, middle - straight, middle + straight);
      const cornerY = clamp(sourceY, middle - straight, middle + straight);
      const distance = Math.hypot(sourceX - cornerX, sourceY - cornerY);
      const toEdge = distance > radius ? radius / distance : 1;
      const edge = offsetOf(
        cornerX + (sourceX - cornerX) * toEdge,
        cornerY + (sourceY - cornerY) * toEdge,
      );
      const inside = clamp((radius - distance) / feather, 0, 1);
      const source = offsetOf(sourceX, sourceY);
      const target = (y * size + x) * 4;
      for (let channel = 0; channel < 3; channel++) {
        colour[target + channel] = Math.round(
          inside * data[source + channel] + (1 - inside) * smooth[edge + channel],
        );
      }
      colour[target + 3] = 255;
      // The strokes are brighter in their own colour than the glow round them.
      const brightness = Math.max(data[source], data[source + 1], data[source + 2]);
      glyph[target + 3] = Math.round(inside * 255 * clamp((brightness - 175) / 30, 0, 1));
    }
  }
  fillEnclosed(glyph, size);
  // Launchers cut off anything past the safe circle, so new artwork measured
  // with the old INSIDE and GLYPH would lose part of its glyph.
  const safeRadius = GLYPH.radius * scale;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const outside = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) > safeRadius;
      if (outside && glyph[(y * size + x) * 4 + 3] >= 64) {
        throw new Error(
          `the glyph reaches past Android's ${SAFE_DP}dp safe circle at (${x}, ${y}) of the ${size}px layer; measure INSIDE and GLYPH again`,
        );
      }
    }
  }
  const raw = { raw: { width: size, height: size, channels: 4 } };
  const visibleSize = Math.round((size * VISIBLE_DP) / LAYER_DP);
  const margin = Math.floor((size - visibleSize) / 2);
  return {
    foreground: await sharp(colour, raw).png().toBuffer(),
    monochrome: await sharp(glyph, raw).png().toBuffer(),
    // What a launcher shows of the layer, and so what a round icon shows.
    visible: await sharp(colour, raw)
      .extract({ left: margin, top: margin, width: visibleSize, height: visibleSize })
      .png()
      .toBuffer(),
    visibleSize,
  };
};

const generate = async () => {
  const sharp = loadSharp();
  // The artwork's fine grain makes full-colour PNGs several times bigger than
  // 256-colour ones. Small ones stay full-colour: tools/verify-mac-icon.test.js
  // checks build/icons/16x16.png with a reader that takes only 8-bit RGBA.
  const png = (image, size) =>
    (size <= 64
      ? image.png()
      : image.png({ palette: true, quality: 100, effort: 10, compressionLevel: 9 })
    ).toBuffer();
  // A light sharpen keeps the thin strokes apart at the smallest sizes. Shrinking
  // this far also leaves an alpha of 1 to 3 in the corners; the linear step
  // turns that back into full transparency.
  const tile = (size) => {
    const image = sharp(MASTER).resize(size, size, { kernel: 'lanczos3' });
    return size <= 32
      ? image
          .sharpen({ sigma: 0.5, m1: 0, m2: 2 })
          .linear([1, 1, 1, 255 / 251], [0, 0, 0, (-4 * 255) / 251])
      : image;
  };

  // Rendered first, so the safe-circle check stops the script before it writes.
  const layer = await renderLayer(sharp);
  for (const [path, size] of TILE_PNGS) {
    write(path, await png(tile(size), size));
  }
  const favicons = [16, 32, 48].map(async (size) => ({
    size,
    data: await tile(size).png().toBuffer(),
  }));
  write('src/favicon.ico', buildIco(await Promise.all(favicons)));

  // iOS home-screen bookmarks: square and opaque, iOS rounds the corners.
  write(
    'src/assets/icons/apple-touch-icon.png',
    await png(sharp(layer.visible).resize(180, 180).removeAlpha(), 180),
  );
  const { visibleSize } = layer;
  const circle = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${visibleSize}" height="${visibleSize}"><circle cx="50%" cy="50%" r="50%"/></svg>`,
  );
  const round = await sharp(layer.visible)
    .composite([{ input: circle, blend: 'dest-in' }])
    .png()
    .toBuffer();
  for (const [density, scale] of Object.entries(ANDROID_DENSITIES)) {
    const folder = `${ANDROID_RES}/mipmap-${density}`;
    const legacy = LEGACY_LAUNCHER_DP * scale;
    const adaptive = LAYER_DP * scale;
    write(
      `${folder}/ic_launcher_round.png`,
      await png(sharp(round).resize(legacy, legacy), legacy),
    );
    write(
      `${folder}/ic_launcher_foreground.png`,
      await png(
        sharp(layer.foreground).resize(adaptive, adaptive).removeAlpha(),
        adaptive,
      ),
    );
    // Android 13+ themed icons use only this layer's alpha.
    write(
      `${folder}/ic_launcher_monochrome.png`,
      await png(sharp(layer.monochrome).resize(adaptive, adaptive), adaptive),
    );
  }
};

generate().catch((error) => {
  console.error(`Failed to generate icons: ${error.message}`);
  process.exitCode = 1;
});
