// Lumen Drift — the hand-in program (Node 22, standard library only).
//
// It copies this repository's game/ and screenshots/ into /output (or
// MAKEFUN_OUTPUT_DIR) and writes /output/dossier.json with buildDossier
// from the vendored make.fun library, so the judge can read the game.
// It takes no arguments and exits 0 on success.
//
// Files are copied by reading their bytes and writing fresh files, then
// chmodded outright (0644 files, 0755 directories): the grader reads
// /output as another user, so inherited permissions cannot be trusted.
// The copy is deterministic: the same repository always writes the same
// bytes, whatever the machine's umask.
//
// Local check:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts

import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-game.ts';
import { DossierError, type DossierCaps } from './vendor/makefun-game.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// The caps this competition's gate holds the entry to.
const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

/** Copy one tree, file by file, as fresh bytes with fixed modes. */
function copyTree(srcDir: string, dstDir: string): void {
  mkdirSync(dstDir, { recursive: true });
  chmodSync(dstDir, 0o755);
  for (const entry of readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const src = join(srcDir, entry.name);
    const dst = join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTree(src, dst);
    } else if (entry.isFile()) {
      writeFileSync(dst, readFileSync(src));
      chmodSync(dst, 0o644);
    } else {
      throw new Error(`main.ts: ${src} is not a plain file or directory (game/ and screenshots/ hold plain files only)`);
    }
  }
}

/** A short, plain-English list of what buildDossier would refuse, so a
 * local run names the problem instead of only the first refusal. */
function refusalLines(dir: string): string[] {
  const lines: string[] = [];
  const count = (n: number): string => n.toLocaleString('en-US');
  const gameDir = join(dir, 'game');
  const shotsDir = join(dir, 'screenshots');
  let gameFiles = 0;
  let gameDirs = 0;
  let gameBytes = 0;
  const walk = (d: string, rel: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = rel === '' ? e.name : `${rel}/${e.name}`;
      if (Buffer.byteLength(p) > 1000) lines.push(`dossier cap: game/${p} is a path over 1000 bytes`);
      if (e.isDirectory()) {
        gameDirs++;
        walk(join(d, e.name), p);
      } else if (e.isFile()) {
        gameFiles++;
        gameBytes += lstatSync(join(d, e.name)).size;
        if (p === 'index.html' && lstatSync(join(d, e.name)).size > 1048576) {
          lines.push('dossier cap: game/index.html is over 1 MiB');
        }
      } else {
        lines.push(`dossier: game/${p} is a symbolic link or special file`);
      }
    }
  };
  try {
    walk(gameDir, '');
  } catch {
    lines.push('dossier: game/ is missing or not a directory');
  }
  if (gameFiles + gameDirs > 993) lines.push(`dossier cap: game/ has ${count(gameFiles + gameDirs)} files and directories (max 993)`);
  if (gameBytes > 50331648) lines.push(`dossier cap: game/ is ${count(gameBytes)} bytes (max 48 MiB)`);
  try {
    const shots = readdirSync(shotsDir, { withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort();
    if (shots.length === 0) lines.push('dossier: screenshots/ holds no image');
    if (shots.length > 4) lines.push(`dossier cap: screenshots/ has ${count(shots.length)} files (max 4)`);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const name of shots) {
      const path = join(shotsDir, name);
      const bytes = lstatSync(path).size;
      if (bytes > 262144) lines.push(`dossier cap: screenshots/${name} is ${count(bytes)} bytes (max 256 KiB)`);
      const head = readFileSync(path).subarray(0, 8);
      if (!head.equals(png) && !(head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)) {
        lines.push(`dossier: screenshots/${name} is neither a PNG nor a JPEG`);
      }
    }
  } catch {
    lines.push('dossier: screenshots/ is missing or not a directory');
  }
  return lines;
}

mkdirSync(out, { recursive: true });
// Start from a clean slate, so a stale file from an earlier run can never
// leak into this one.
rmSync(join(out, 'game'), { recursive: true, force: true });
rmSync(join(out, 'screenshots'), { recursive: true, force: true });
rmSync(join(out, 'dossier.json'), { force: true });

copyTree(join(here, 'game'), join(out, 'game'));
copyTree(join(here, 'screenshots'), join(out, 'screenshots'));

try {
  writeFileSync(join(out, 'dossier.json'), buildDossier(out, caps));
  chmodSync(join(out, 'dossier.json'), 0o644);
} catch (err) {
  if (!(err instanceof DossierError)) throw err;
  const found = refusalLines(out);
  if (found.length === 0) {
    console.error(`main.ts: no dossier.json written: ${err.message}`);
  } else {
    console.error(
      [
        `main.ts: no dossier.json written: buildDossier refuses this entry (${found.length === 1 ? '1 reason' : `${found.length} reasons`}):`,
        ...found.map((line) => `  ${line}`),
        `(buildDossier stopped at the first it met: ${err.message})`,
      ].join('\n'),
    );
  }
  process.exitCode = 1;
}
