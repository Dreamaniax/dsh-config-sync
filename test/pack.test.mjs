import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { snapshot } from '../lib/core/pack.js'

const scratch = mkdtempSync(join(tmpdir(), 'dsh-config-sync-pack-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function write(path, text) {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

/**
 * A machine plus a repository that already holds one skill the machine lacks.
 * The repository also holds the five profile settings files from an earlier
 * layout; the snapshot must leave them exactly as they are.
 */
function fixture(name) {
  const root = join(scratch, name)
  const repo = join(root, 'repo')
  const home = join(root, 'home')
  const agents = join(root, 'agents')

  write(join(repo, 'skills', 'oldskill', 'SKILL.md'), '# old\n')
  write(join(repo, 'profiles', 'desktop', 'cordis.patch.yml'), 'agent-default-model:\n  model: deepseek-chat\ncwd: /repo\n')
  write(join(repo, 'profiles', 'desktop', 'package.json'), JSON.stringify({ name: 'p', dependencies: { a: '1.0.0' } }, null, 2))
  git(repo, ['init', '--quiet', '--initial-branch', 'main'])
  git(repo, ['config', 'user.email', 't@e.c'])
  git(repo, ['config', 'user.name', 'T'])
  git(repo, ['add', '-A'])
  git(repo, ['commit', '--quiet', '-m', 'repo init'])

  write(join(home, 'skills', 'alpha', 'SKILL.md'), '# alpha\n')
  write(join(agents, 'skills', 'beta', 'SKILL.md'), '# beta\n')
  write(join(home, 'AGENTS.md'), '# agents local\n')
  write(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), 'agent-default-model:\n  model: deepseek-chat\n  reasoningEffort: high\ncwd: /local\n')
  write(join(home, 'profiles', 'desktop', 'package.json'), JSON.stringify({
    name: 'p',
    dependencies: {
      a: '1.0.0',
      local: `link:${join(root, 'local-plugin')}`,
    },
  }, null, 2))
  write(join(home, 'learning', 'scripts', 'run-weekly.sh'), '#!/bin/sh\necho weekly\n')

  return { root, repo, home, agents }
}

test('snapshot dry run reports skills changes without writing or uploading profile settings', () => {
  const { repo, home, agents } = fixture('dry')
  const before = readFileSync(join(repo, 'profiles', 'desktop', 'package.json'), 'utf8')
  const plan = snapshot({ repoPath: repo, dshHome: home, agentsHome: agents, dryRun: true })
  assert.equal(plan.dryRun, true)
  assert.ok(plan.changes.added.includes('alpha/SKILL.md'))
  assert.equal(plan.changes.added.some((entry) => entry.startsWith('weekly/')), false)
  assert.equal(plan.changes.updated.some((entry) => entry.startsWith('profiles/')), false)
  assert.equal(readFileSync(join(repo, 'profiles', 'desktop', 'package.json'), 'utf8'), before)
  assert.equal(existsSync(join(repo, 'AGENTS.md')), false)
  assert.equal(existsSync(join(repo, 'weekly', 'run-weekly.sh')), false)
})

test('snapshot writes skills, agents-skills, AGENTS.md and MANIFEST only', () => {
  const { repo, home, agents } = fixture('write')
  const beforePatch = readFileSync(join(repo, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')
  const result = snapshot({ repoPath: repo, dshHome: home, agentsHome: agents, dryRun: false })
  assert.equal(result.dryRun, false)
  assert.equal(readFileSync(join(repo, 'skills', 'alpha', 'SKILL.md'), 'utf8'), '# alpha\n')
  assert.equal(readFileSync(join(repo, 'agents-skills', 'beta', 'SKILL.md'), 'utf8'), '# beta\n')
  assert.equal(readFileSync(join(repo, 'AGENTS.md'), 'utf8'), '# agents local\n')

  const manifest = readFileSync(join(repo, 'MANIFEST.md'), 'utf8')
  assert.ok(manifest.includes('- 技能数：2'))
  assert.ok(manifest.includes('- 跨 agent 技能数：1'))
  assert.ok(existsSync(join(repo, 'MANIFEST.local.md')))

  // The five profile settings files are machine-local: no link normalisation,
  // no DSH-home placeholder, no reasoningEffort adoption, no secret rewrite.
  const patch = readFileSync(join(repo, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')
  assert.equal(patch, beforePatch)
  assert.ok(!patch.includes('__DSH_HOME__'))
  assert.ok(!patch.includes('/local'))
  const pkg = JSON.parse(readFileSync(join(repo, 'profiles', 'desktop', 'package.json'), 'utf8'))
  assert.equal(pkg.dependencies.local, undefined)
})

test('snapshot leaves a machine-local weekly pipeline out of the repository', () => {
  const { repo, home, agents } = fixture('weekly-local')
  write(join(home, 'learning', 'scripts', 'collect.mjs'), 'export const collect = 1\n')
  write(join(repo, 'weekly', 'history.jsonl'), '{"week":"2026-W48"}\n')
  const plan = snapshot({ repoPath: repo, dshHome: home, agentsHome: agents, dryRun: true })
  assert.equal(plan.changes.added.some((entry) => entry.startsWith('weekly/')), false)
  assert.equal(plan.changes.updated.some((entry) => entry.startsWith('weekly/')), false)

  snapshot({ repoPath: repo, dshHome: home, agentsHome: agents, dryRun: false })
  assert.equal(existsSync(join(repo, 'weekly', 'run-weekly.sh')), false)
  assert.equal(existsSync(join(repo, 'weekly', 'collect.mjs')), false)
  assert.equal(readFileSync(join(repo, 'weekly', 'history.jsonl'), 'utf8'), '{"week":"2026-W48"}\n')
})

test('snapshot reports repository-only entries instead of deleting them', () => {
  const { repo, home, agents } = fixture('nodelete')
  const result = snapshot({ repoPath: repo, dshHome: home, agentsHome: agents, dryRun: false })
  assert.equal(existsSync(join(repo, 'skills', 'oldskill', 'SKILL.md')), true)
  assert.ok(result.warnings.some((warning) => warning.includes('exist only in the repository')))
})

test('snapshot deletes repository-only entries only when allowDelete is set', () => {
  const { repo, home, agents } = fixture('delete')
  snapshot({ repoPath: repo, dshHome: home, agentsHome: agents, dryRun: false, allowDelete: true })
  assert.equal(existsSync(join(repo, 'skills', 'oldskill')), false)
})

test('snapshot mirrors .dsh-market state but never its activity log', () => {
  const { repo, home, agents } = fixture('market')
  write(join(home, 'profiles', 'desktop', '.dsh-market', 'state.json'), '{"version":1}\n')
  write(join(home, 'profiles', 'desktop', '.dsh-market', 'log.ndjson'), '{"local":true}\n')
  write(join(home, 'profiles', 'desktop', '.dsh-market', 'discovery-compatibility-v1.json'), '{}\n')

  const plan = snapshot({ repoPath: repo, dshHome: home, agentsHome: agents, dryRun: true })
  assert.ok(plan.changes.added.includes('.dsh-market/state.json'))
  assert.equal(plan.changes.added.includes('.dsh-market/log.ndjson'), false, 'the activity log stays local')

  snapshot({ repoPath: repo, dshHome: home, agentsHome: agents, dryRun: false })
  assert.equal(readFileSync(join(repo, 'profiles', 'desktop', '.dsh-market', 'state.json'), 'utf8'), '{"version":1}\n')
  assert.equal(existsSync(join(repo, 'profiles', 'desktop', '.dsh-market', 'log.ndjson')), false)
})

test('includeMarket:false keeps the marketplace state off the snapshot', () => {
  const { repo, home, agents } = fixture('market-off')
  write(join(home, 'profiles', 'desktop', '.dsh-market', 'state.json'), '{"version":1}\n')
  const plan = snapshot({ repoPath: repo, dshHome: home, agentsHome: agents, dryRun: true, includeMarket: false })
  assert.equal(plan.mirrors.some((mirror) => mirror.name === '.dsh-market'), false)
  assert.ok(plan.warnings.some((warning) => warning.includes('.dsh-market')))
})
