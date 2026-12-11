import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const RAW_ROOT = path.resolve('data/raw');
const REPO_BASE = 'https://api.gtfs-data.jp/v2/organizations';

const feed = (name, org, feedId) => ({
  name,
  url: `${REPO_BASE}/${org}/feeds/${feedId}/files/feed.zip?rid=current`,
});

const FEEDS = [
  feed('chitetsu_tram', 'chitetsu', 'chitetsushinaidensha'),
  feed('manyosen', 'manyosen', 'manyosen'),
  feed('chitetsubus', 'chitetsu', 'chitetsubus'),
  feed('kaetsuno', 'kaetsunou', 'kaetsunouippan'),
  feed('kaetsuno_himi', 'kaetsunou', 'kaetsunouhimi'),
  feed('sekaiisan', 'kaetsunou', 'kaetsunousekaiisan'),
  feed('maidohaya', 'toyamacity', 'maidohayabus'),
  feed('takaoka', 'takaokacity', 'koueibus'),
  feed('imizu', 'imizucity', 'imizushi'),
  feed('kurobe', 'kurobecity', 'shinkansenikuji-ishida-aimoto-minibus'),
  feed('uozu', 'uozucity', 'junkai'),
  feed('namerikawa', 'namerikawacity', 'norumycar'),
  feed('tonami', 'tonamicity', 'tonamishieibasu'),
  feed('nanto', 'nantocity', 'nanbus'),
  feed('oyabe', 'oyabecity', 'oyabecitybus'),
  feed('kamiichi', 'kamiichitown', 'kamiichi'),
  feed('tateyama', 'tateyamatown', 'tateyama'),
  feed('nyuzen', 'nyuzentown', 'noranmaicar'),
  feed('asahi', 'toyama-asahitown', 'asahimachibus'),
  feed('toyama_kureha', 'toyamacity', 'kurehaikiikibus'),
  feed('toyama_fuchu', 'toyamacity', 'fuchucommunitybus'),
  feed('toyama_yatsuo', 'toyamacity', 'yatsuocommunitybus'),
  feed('toyama_oyama', 'toyamacity', 'oyamacommunitybus'),
  feed('toyama_horikawa', 'toyamacity', 'horikawaminamicommunitybus'),
  feed('toyama_yamada', 'toyamacity', 'yamadacommunitybus'),
];

function extractZip(zipPath, destDir) {
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });
  if (process.platform === 'win32') {
    execFileSync(
      'powershell',
      ['-NoProfile', '-Command', `Expand-Archive -Path '${zipPath}' -DestinationPath '${destDir}' -Force`],
      { stdio: 'inherit' },
    );
  } else {
    execFileSync('unzip', ['-oq', zipPath, '-d', destDir], { stdio: 'inherit' });
  }
}

fs.mkdirSync(RAW_ROOT, { recursive: true });

// Download in parallel (4 concurrent) for fast CI and local updates
const concurrency = 4;
let cursor = 0;
async function worker() {
  while (cursor < FEEDS.length) {
    const f = FEEDS[cursor++];
    const res = await fetch(f.url, {
      headers: { 'User-Agent': 'MiniToyama3D/0.5 (https://github.com/SalmOn1837020/minitoyama3d)' },
      signal: AbortSignal.timeout(45_000),
    });
    if (res.status === 404 && !['chitetsu_tram', 'manyosen', 'chitetsubus', 'kaetsuno'].includes(f.name)) {
      console.warn(`Skipping unavailable feed ${f.name}: HTTP 404`);
      continue;
    }
    if (!res.ok) throw new Error(`Failed to fetch ${f.name}: HTTP ${res.status}`);
    const zipPath = path.join(RAW_ROOT, `${f.name}.zip`);
    const destDir = path.join(RAW_ROOT, f.name);
    fs.writeFileSync(zipPath, Buffer.from(await res.arrayBuffer()));
    extractZip(zipPath, destDir);
    console.log(`Fetched & extracted ${f.name}`);
  }
}

await Promise.all(Array.from({ length: concurrency }, () => worker()));
console.log(`Fetched all ${FEEDS.length} Toyama CC0 GTFS feeds.`);
