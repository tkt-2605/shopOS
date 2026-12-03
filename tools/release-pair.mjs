#!/usr/bin/env node
/*
 * The release-pair test: an older release's till and this build's till, in one
 * shop, syncing.
 *
 *   node tools/release-pair.mjs            # against the newest release tag
 *   node tools/release-pair.mjs v0.6.0     # against a chosen one
 *
 * Unpacks that release's packages/core into .release-pair/<tag>/ with
 * `git archive` -- plain files, no worktree and no links, so nothing here can
 * reach into the working copy (3 Dec: a worktree's links did) -- and runs
 * packages/core/test/releasePair.test.ts with RELEASE_PAIR_ROOT pointing at it.
 * The old code finds its libraries in this repository's node_modules, two
 * folders up.
 *
 * Why it exists: every other sync test runs this build on every till. A
 * migration called additive that is not would pass all of them and break a
 * shop whose tills update a day apart. This is the test of that one claim.
 */
import { spawnSync, spawn } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const git = (...args) => {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.trim()}`)
  return r.stdout.trim()
}

/* The release before this commit. From HEAD^ rather than HEAD, so that run on
   the commit a tag names -- as release.yml does -- it is the release before
   that one, not the release against itself. */
const tag = process.argv[2] ?? git('describe', '--tags', '--abbrev=0', '--match', 'v*', 'HEAD^')
if (!/^v\d+\.\d+\.\d+$/.test(tag)) { console.error(`"${tag}" is not a release tag like v0.8.4`); process.exit(2) }
git('rev-parse', '--verify', `${tag}^{commit}`)

const HOME = join(ROOT, '.release-pair')
const dir = join(HOME, tag)

/** Refuses a folder holding any link, so removing it can never follow one out. */
function assertNoLinks(path) {
  const st = lstatSync(path)
  if (st.isSymbolicLink()) throw new Error(`${path} is a link; not touching it`)
  if (!st.isDirectory()) return
  for (const entry of readdirSync(path)) assertNoLinks(join(path, entry))
}

if (existsSync(dir)) {
  assertNoLinks(dir)
  rmSync(dir, { recursive: true, force: true })
}
mkdirSync(dir, { recursive: true })

await new Promise((done, fail) => {
  const archive = spawn('git', ['archive', '--format=tar', tag, 'packages/core', 'tsconfig.base.json'], { cwd: ROOT })
  // Run inside the folder rather than `-C <dir>`: Git's tar reads `C:\...` as a remote host.
  const untar = spawn('tar', ['-x', '-f', '-'], { cwd: dir })
  archive.stdout.pipe(untar.stdin)
  archive.on('error', fail)
  untar.on('error', fail)
  untar.on('close', (code) => (code === 0 ? done() : fail(new Error(`tar exited ${code}`))))
})
console.log(`${tag} unpacked to ${dir}`)

/* Core's own libraries (drizzle-orm and the like) are installed in
   packages/core/node_modules, not at the root, so the old copy cannot find them
   by walking up. Copied as plain files, links followed and never made: a link
   from here into the working copy is what a removal once followed. These are
   this build's versions, which is right for the releases a shop could still be
   on; a release whose libraries differ shows up as a failed import, not as a
   wrong answer. */
const libs = join(ROOT, 'packages', 'core', 'node_modules')
if (existsSync(libs)) {
  cpSync(libs, join(dir, 'packages', 'core', 'node_modules'), { recursive: true, dereference: true })
}
assertNoLinks(dir)

const run = spawnSync('npx', ['vitest', 'run', 'packages/core/test/releasePair.test.ts'], {
  cwd: ROOT,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, RELEASE_PAIR_ROOT: join(dir, 'packages', 'core'), RELEASE_PAIR_TAG: tag },
})
process.exit(run.status ?? 1)
