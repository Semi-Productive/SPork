'use strict';

// Keeps the places that give SPork its own identity in step after an upstream
// merge. Run by .github/workflows/spork-release.yml, not by `npm run lint`: the
// list of tests there is one long line that upstream keeps changing.

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { load } = require('js-yaml');
const { parseTag, stampGradle, stampPackageJson } = require('./stamp-spork-version');

const ROOT = join(__dirname, '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8').replace(/\r\n/g, '\n');

const APP_ID = 'io.github.semiproductive.spork';
const UPSTREAM_ANDROID_ID = 'com.superproductivity.superproductivity';
const BUILDER = load(read('electron-builder.yaml'));
const GRADLE = read('android/app/build.gradle');
const PACKAGE_TEXT = read('package.json');

test('the desktop app uses one name and ID', () => {
  assert.equal(BUILDER.appId, APP_ID);
  assert.equal(BUILDER.mac.appId, APP_ID);
  assert.equal(BUILDER.productName, 'SPork');
  assert.equal(BUILDER.extraMetadata.name, BUILDER.linux.executableName);
  // Electron names the data folder after productName. Without it, SPork would
  // open the official app's data.
  assert.equal(JSON.parse(PACKAGE_TEXT).productName, 'SPork');
  assert.match(read('electron/start-app.ts'), /const APP_DISPLAY_NAME = 'SPork';/);
});

test('autostart and relaunch use the packaged Linux names', () => {
  const name = BUILDER.linux.executableName;
  const appControl = read('electron/ipc-handlers/app-control.ts');
  assert.ok(appControl.includes(`join(dirname(process.execPath), '${name}')`));
  assert.ok(appControl.includes(`'${name}.desktop'`));
});

test('the spork Android flavor has its own app ID', () => {
  const flavor = GRADLE.match(/\n {8}spork \{([\s\S]*?)\n {8}\}/);
  assert.ok(flavor, 'no spork flavor in build.gradle');
  assert.ok(flavor[1].includes(`applicationId "${APP_ID}"`));
});

test('the spork launcher shortcuts differ from upstream only in targetPackage', () => {
  const withoutComments = (text) => text.replace(/<!--[\s\S]*?-->\n/g, '');
  const upstream = read('android/app/src/main/res/xml/shortcuts.xml');
  const spork = read('android/app/src/spork/res/xml/shortcuts.xml');
  assert.equal(
    withoutComments(spork),
    withoutComments(upstream).replaceAll(
      `targetPackage="${UPSTREAM_ANDROID_ID}"`,
      `targetPackage="${APP_ID}"`,
    ),
    'copy the change in src/main to src/spork',
  );
});

test('every string the spork flavor replaces still exists upstream', () => {
  const names = (text) =>
    [...text.matchAll(/<string name="([^"]+)"/g)].map((match) => match[1]);
  const upstream = names(read('android/app/src/main/res/values/strings.xml'));
  const spork = names(read('android/app/src/spork/res/values/strings.xml'));
  assert.ok(spork.length > 0);
  for (const name of spork) {
    assert.ok(upstream.includes(name), `${name} is gone from src/main`);
  }
});

test('a tag must be a SPork tag for the upstream version in this code', () => {
  assert.equal(parseTag('spork-v20.3.2-spork.1', '20.3.2'), '20.3.2-spork.1');
  for (const tag of [undefined, '', 'v20.3.2', 'spork-v20.3.2', '20.3.2-spork.1']) {
    assert.throws(() => parseTag(tag, '20.3.2'), /is not a SPork tag/);
  }
  assert.throws(() => parseTag('spork-v20.4.0-spork.1', '20.3.2'), /upstream 20\.3\.2/);
});

test('stamping changes only the version lines of the real files', () => {
  const changedLines = (before, after) => {
    const old = before.split('\n');
    return after.split('\n').filter((line, index) => line !== old[index]);
  };
  assert.deepEqual(
    changedLines(PACKAGE_TEXT, stampPackageJson(PACKAGE_TEXT, '20.3.2-spork.1')),
    ['  "version": "20.3.2-spork.1",'],
  );
  assert.deepEqual(changedLines(GRADLE, stampGradle(GRADLE, '20.3.2-spork.1')), [
    '        versionCode 20_03_02_0001',
    '        versionName "20.3.2-spork.1"',
  ]);
});

test('each release has a higher Android version code than the one before', () => {
  const codes = ['20.3.2-spork.1', '20.3.2-spork.2', '20.4.0-spork.1'].map((version) =>
    Number(
      stampGradle(GRADLE, version)
        .match(/versionCode ([\d_]+)/)[1]
        .replaceAll('_', ''),
    ),
  );
  assert.deepEqual(
    codes,
    [...codes].sort((a, b) => a - b),
  );
  assert.equal(new Set(codes).size, codes.length);
});
