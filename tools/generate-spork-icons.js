#!/usr/bin/env node
'use strict';

/**
 * Renders SPork's app icon from build/spork-icon.svg into every PNG and ICO the
 * desktop, web and Android builds use. Run it after editing the SVG.
 *
 * Not covered: the macOS icon has its own shape (edit build/icon-mac.svg, then
 * run tools/generate-mac-icon.js), and Android's adaptive icon is a vector in
 * android/app/src/spork/res. Store and iOS icons are still upstream's.
 */

const { mkdirSync, writeFileSync } = require('node:fs');
const { dirname, join } = require('node:path');
const { loadSharp } = require('./generate-mac-icon');

const ROOT = join(__dirname, '..');
const SOURCE_SVG = join(ROOT, 'build', 'spork-icon.svg');
const BACKGROUND = '#E8480C';

const ANDROID_LAUNCHER_SIZES = {
  mdpi: 48,
  hdpi: 72,
  xhdpi: 96,
  xxhdpi: 144,
  xxxhdpi: 192,
};

const PNGS = [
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
  ...Object.entries(ANDROID_LAUNCHER_SIZES).flatMap(([density, size]) =>
    ['ic_launcher', 'ic_launcher_round'].map((name) => [
      `android/app/src/spork/res/mipmap-${density}/${name}.png`,
      size,
    ]),
  ),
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

const generate = async () => {
  const sharp = loadSharp();
  // The SVG is 512px wide; a higher density keeps the 1080px icon sharp.
  const render = (size) =>
    sharp(SOURCE_SVG, { density: 216 }).resize(size, size).ensureAlpha();

  for (const [path, size] of PNGS) {
    write(path, await render(size).png().toBuffer());
  }
  // iOS home-screen bookmarks: square and opaque, iOS rounds the corners.
  write(
    'src/assets/icons/apple-touch-icon.png',
    await render(180).flatten({ background: BACKGROUND }).png().toBuffer(),
  );
  const favicons = [16, 32, 48].map(async (size) => ({
    size,
    data: await render(size).png().toBuffer(),
  }));
  write('src/favicon.ico', buildIco(await Promise.all(favicons)));
};

generate().catch((error) => {
  console.error(`Failed to generate icons: ${error.message}`);
  process.exitCode = 1;
});
