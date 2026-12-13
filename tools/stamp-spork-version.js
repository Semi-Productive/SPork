#!/usr/bin/env node
'use strict';

/**
 * Writes a SPork release version into package.json and the Android build, in the
 * release job's working copy only. It is never committed: upstream changes the
 * same lines in every release, so a committed version would conflict on merge.
 *
 * Usage: node tools/stamp-spork-version.js spork-v20.3.2-spork.1
 */

const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { getAndroidVersionInfo } = require('./release-notes');

const ROOT = join(__dirname, '..');
const TAG_REGEX = /^spork-v((\d+\.\d+\.\d+)-spork\.\d+)$/;

/** Replaces the one match of `regex`, so a changed file can't go unstamped. */
const replaceOnce = (text, regex, replacement, label) => {
  const count = [...text.matchAll(new RegExp(regex, 'gm'))].length;
  if (count !== 1) {
    throw new Error(`Expected one ${label}, found ${count}`);
  }
  return text.replace(new RegExp(regex, 'm'), replacement);
};

const parseTag = (tag, upstreamVersion) => {
  const match = tag?.match(TAG_REGEX);
  if (!match) {
    throw new Error(`"${tag}" is not a SPork tag such as spork-v20.3.2-spork.1`);
  }
  const [, version, baseVersion] = match;
  if (baseVersion !== upstreamVersion) {
    throw new Error(
      `${tag} says upstream ${baseVersion}, but this code is upstream ${upstreamVersion}`,
    );
  }
  return version;
};

const stampPackageJson = (text, version) =>
  replaceOnce(
    text,
    '^  "version": "[^"]+"',
    `  "version": "${version}"`,
    'version in package.json',
  );

const stampGradle = (text, version) => {
  const { versionCodeWithUnderscores } = getAndroidVersionInfo(version);
  const withCode = replaceOnce(
    text,
    'versionCode [\\d_]+$',
    `versionCode ${versionCodeWithUnderscores}`,
    'versionCode in build.gradle',
  );
  return replaceOnce(
    withCode,
    'versionName "[^"]+"',
    `versionName "${version}"`,
    'versionName in build.gradle',
  );
};

const main = () => {
  const packagePath = join(ROOT, 'package.json');
  const gradlePath = join(ROOT, 'android', 'app', 'build.gradle');
  const packageText = readFileSync(packagePath, 'utf8');
  const version = parseTag(process.argv[2], JSON.parse(packageText).version);
  const gradleText = stampGradle(readFileSync(gradlePath, 'utf8'), version);
  writeFileSync(packagePath, stampPackageJson(packageText, version));
  writeFileSync(gradlePath, gradleText);
  console.log(`Stamped ${version}`);
};

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { parseTag, stampGradle, stampPackageJson };
