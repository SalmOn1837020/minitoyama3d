import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const RAW_ROOT = path.resolve('data/raw');

const FEEDS = [
  {
    name: 'chitetsu_tram',
    url: 'https://api.gtfs-data.jp/v2/organizations/chitetsu/feeds/chitetsushinaidensha/files/feed.zip?rid=current',
  },
  {
    name: 'manyosen',
    url: 'https://api.gtfs-data.jp/v2/organizations/manyosen/feeds/manyosen/files/feed.zip?rid=current',
  },
  {
    name: 'chitetsubus',
    url: 'https://api.gtfs-data.jp/v2/organizations/chitetsu/feeds/chitetsubus/files/feed.zip?rid=current',
  },
  {
    name: 'sekaiisan',
    url: 'https://api.gtfs-data.jp/v2/organizations/kaetsunou/feeds/kaetsunousekaiisan/files/feed.zip?rid=current',
  },
  {
    name: 'maidohaya',
    url: 'https://api.gtfs-data.jp/v2/organizations/toyamacity/feeds/maidohayabus/files/feed.zip?rid=current',
  },
];

function extractZip(zipPath, destDir) {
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

for (const feed of FEEDS) {
  console.log(`Downloading ${feed.name}...`);
  const res = await fetch(feed.url, {
    headers: { 'User-Agent': 'MiniToyama3D/0.4 (https://github.com/SalmOn1837020/minitoyama3d)' },
  });
  if (!res.ok) throw new Error(`Failed to fetch ${feed.name}: HTTP ${res.status}`);
  const zipPath = path.join(RAW_ROOT, `${feed.name}.zip`);
  const destDir = path.join(RAW_ROOT, feed.name);
  fs.writeFileSync(zipPath, Buffer.from(await res.arrayBuffer()));
  extractZip(zipPath, destDir);
  console.log(`  Extracted ${feed.name} -> ${destDir}`);
}
