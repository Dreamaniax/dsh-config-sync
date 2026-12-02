import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { applyInvocation, updateMachine } from '../lib/core/update.js'

const here = dirname(fileURLToPath(import.meta.url))
const modulePath = resolve(here, '..', 'lib', 'core', 'update.js')
const scratch = mkdtempSync(join(tmpdir(), 'dsh-update-'))

after(() => rmSync(scratch, { recursive: true, force: true }))

/** Run git with a pipe, returning stdout. */
function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

/** Configure a repository so commits work in a scratch environment. */
function configure(repo) {
  git(repo, 'config', 'user.name', 'Update Test')
  git(repo, 'config', 'user.email', 'update@example.com')
  git(repo, 'config', 'commit.gpgsign', 'false')
}

/** Create an empty bare repository that acts as origin. */
function createOrigin(name) {
  const bare = join(scratch, `${name}-origin.git`)
  mkdirSync(bare, { recursive: true })
  git(bare, 'init', '--quiet', '--bare', '--initial-branch', 'main')
  return bare
}

/**
 * Create a working checkout with a published `main` branch.
 *
 * Returns the checkout plus the origin, so a test can add a commit to the
 * remote and fetch it to simulate an incoming update.
 */
function createRepo(name) {
  const origin = createOrigin(name)
  const repo = join(scratch, name)
  mkdirSync(repo, { recursive: true })
  git(repo, 'init', '--quiet', '--initial-branch', 'main')
  configure(repo)
  writeFileSync(join(repo, 'README.md'), '# dsh-config\n')
  git(repo, 'add', 'README.md')
  git(repo, 'commit', '--quiet', '-m', 'initial')
  git(repo, 'remote', 'add', 'origin', origin)
  git(repo, 'push', '--quiet', '-u', 'origin', 'main')
  return { repo, origin }
}

/** Push one new commit to origin and fetch it into the checkout. */
function advanceOrigin(origin, repo) {
  const other = join(scratch, `${Date.now()}-${Math.random().toString(16).slice(2)}`)
  git(scratch, 'clone', '--quiet', origin, other)
  configure(other)
  writeFileSync(join(other, 'CHANGELOG.md'), 'one more\n')
  git(other, 'add', 'CHANGELOG.md')
  git(other, 'commit', '--quiet', '-m', 'remote commit')
  git(other, 'push', '--quiet', 'origin', 'main')
  git(repo, 'fetch', '--quiet', 'origin')
}

/** Build a live DSH home with one profile, secrets and a deployed cordis. */
function createDshHome(name, dependencies) {
  const home = join(scratch, `${name}-dsh`)
  const profile = join(home, 'profiles', 'desktop')
  mkdirSync(profile, { recursive: true })
  writeFileSync(
    join(profile, 'package.json'),
    `${JSON.stringify({ name: 'dsh-profile-desktop', dependencies }, null, 2)}\n`,
  )
  writeFileSync(join(profile, 'cordis.patch.yml'), 'patch: {}\n')
  writeFileSync(join(home, 'secrets.env'), 'SECRET=abc123\n')
  return home
}

/** Write a profile plugin contract into the repository checkout. */
function writePluginContract(repo, registry) {
  const dir = join(repo, 'profiles', 'desktop')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'plugins.json'), `${JSON.stringify({ registry }, null, 2)}\n`)
}

/** Commit and publish the profile contract so the checkout stays clean. */
function commitPluginContract(repo, registry) {
  writePluginContract(repo, registry)
  git(repo, 'add', 'profiles/desktop/plugins.json')
  git(repo, 'commit', '--quiet', '-m', 'add plugin contract')
  git(repo, 'push', '--quiet', 'origin', 'main')
}

describe('applyInvocation', () => {
  it('runs the POSIX script through bash with an explicit argument vector', () => {
    const invocation = applyInvocation({ platform: 'darwin', repoPath: '/tmp/dsh-config' })
    assert.equal(invocation.shell, false)
    assert.deepEqual(invocation.command, ['bash', '/tmp/dsh-config/scripts/apply.sh', '--yes'])
  })

  it('runs the Windows batch file through cmd.exe', () => {
    const invocation = applyInvocation({ platform: 'win32', repoPath: 'C:\\dsh-config' })
    assert.equal(invocation.shell, false)
    assert.deepEqual(invocation.command, ['cmd.exe', '/d', '/s', '/c', 'C:\\dsh-config\\scripts\\win\\apply.cmd --yes'])
  })
})

describe('profile-local changes', () => {
  it('do not block an update plan', async () => {
    const { repo } = createRepo('plan-profile-local')
    commitPluginContract(repo, [])
    mkdirSync(join(repo, 'profiles', 'desktop'), { recursive: true })
    writeFileSync(join(repo, 'profiles', 'desktop', 'package.json'), '{}\n')
    git(repo, 'add', 'profiles/desktop/package.json')
    git(repo, 'commit', '--quiet', '-m', 'profile snapshot')
    git(repo, 'push', '--quiet', 'origin', 'main')
    writeFileSync(join(repo, 'profiles', 'desktop', 'package.json'), '{"dependencies":{}}\n')
    const home = createDshHome('profile-local', {})
    const result = await updateMachine({
      repoPath: repo,
      dshHome: home,
      profile: 'desktop',
      dryRun: true,
      pullRunner: async () => ({ ok: true, incomingCommits: 0, before: '', after: '', mirrors: [], warnings: [] }),
    })
    assert.equal(result.reasons.length, 0)
    assert.equal(result.repo.clean, true)
    assert.ok(result.warnings.some((warning) => warning.includes('profile 设置文件')))
  })
})

describe('updateMachine dry run', () => {
  it('reports a clean checkout with one incoming commit and one missing plugin', async () => {
    const { repo, origin } = createRepo('plan-clean')
    commitPluginContract(repo, ['dsh-syn-config', 'plugin-a', 'plugin-b'])
    const dshHome = createDshHome('plan-clean', { 'dsh-syn-config': '*', 'plugin-a': '*' })
    advanceOrigin(origin, repo)

    const result = await updateMachine({
      repoPath: repo,
      dshHome,
      dryRun: true,
      pullRunner: async () => ({
        ok: true,
        dryRun: true,
        pulled: false,
        incomingCommits: 1,
        incomingSubjects: ['remote commit'],
        mirrors: [{ name: 'Skills', planned: { added: ['skill-x'], updated: [], deleted: [] } }],
      }),
    })

    assert.equal(result.ok, true)
    assert.equal(result.dryRun, true)
    assert.deepEqual(result.reasons, [])
    assert.equal(result.repo.present, true)
    assert.equal(result.repo.branch, 'main')
    assert.equal(result.repo.clean, true)
    assert.equal(result.repo.behind, 1)
    assert.equal(result.repo.ahead, 0)
    assert.equal(result.repo.incoming.length, 1)
    assert.match(result.repo.incoming[0].sha, /^[0-9a-f]{40}$/u)
    assert.equal(result.repo.incoming[0].subject, 'remote commit')
    assert.deepEqual(result.missingPlugins, ['plugin-b'])
    assert.deepEqual(result.secrets, { envPresent: true, cordisPresent: true })
    assert.equal(result.pull.incomingCommits, 1)
    assert.equal(result.pull.pulled, false)
    assert.deepEqual(result.pull.mirrors, [{ name: 'Skills', added: 1, updated: 0, deleted: 0 }])
    assert.equal(result.apply, null)
    assert.ok(result.notes.some((note) => note.includes('dry run')))
  })

  it('plans with the real pull implementation without mutating the checkout', async () => {
    const { repo, origin } = createRepo('real-plan')
    commitPluginContract(repo, ['dsh-syn-config'])
    const dshHome = createDshHome('real-plan', {})
    advanceOrigin(origin, repo)
    const headBefore = git(repo, 'rev-parse', 'HEAD')

    const result = await updateMachine({ repoPath: repo, dshHome, dryRun: true })

    assert.equal(result.ok, true)
    assert.equal(result.repo.behind, 1)
    assert.equal(result.pull.ok, true)
    assert.equal(result.pull.pulled, false)
    assert.equal(result.pull.incomingCommits, 1)
    assert.ok(result.pull.mirrors.length >= 1)
    assert.equal(result.apply, null)
    assert.equal(git(repo, 'rev-parse', 'HEAD'), headBefore)
  })

  it('refuses to plan an update without an upstream branch', async () => {
    const repo = join(scratch, 'no-upstream')
    mkdirSync(repo, { recursive: true })
    git(repo, 'init', '--quiet', '--initial-branch', 'main')
    configure(repo)
    writeFileSync(join(repo, 'README.md'), '# repo\n')
    git(repo, 'add', 'README.md')
    git(repo, 'commit', '--quiet', '-m', 'initial')
    const dshHome = createDshHome('no-upstream', {})

    const result = await updateMachine({
      repoPath: repo,
      dshHome,
      dryRun: true,
      pullRunner: async () => ({ ok: false, pulled: false, warnings: ['no upstream'] }),
    })

    assert.equal(result.ok, false)
    assert.ok(result.reasons.some((reason) => reason.includes('没有配置上游分支')))
  })

  it('returns a reason when no repo is configured', async () => {
    const result = await updateMachine({ dshHome: createDshHome('unconfigured', {}) })
    assert.equal(result.ok, false)
    assert.ok(result.reasons.some((reason) => reason.includes('repoPath')))
    assert.equal(result.repo.present, false)
    assert.equal(result.apply, null)
  })
})

describe('updateMachine guard', () => {
  it('stops on a dirty worktree without pulling or applying', async () => {
    const { repo } = createRepo('dirty')
    commitPluginContract(repo, ['dsh-syn-config'])
    const dshHome = createDshHome('dirty', { 'dsh-syn-config': '*' })
    writeFileSync(join(repo, 'notes.txt'), 'local edit\n')

    let pullCalls = 0
    let applyCalls = 0
    const result = await updateMachine({
      repoPath: repo,
      dshHome,
      dryRun: false,
      pullRunner: async () => {
        pullCalls += 1
        return { ok: true, pulled: false }
      },
      applyRunner: async () => {
        applyCalls += 1
        return { exitCode: 0, stdout: 'should not run' }
      },
    })

    assert.equal(result.ok, false)
    assert.ok(result.reasons.some((reason) => reason.includes('工作区不干净')))
    assert.equal(result.repo.clean, false)
    assert.equal(pullCalls, 0)
    assert.equal(applyCalls, 0)
    assert.equal(result.pull, null)
    assert.equal(result.apply, null)
  })

  it('stops when local commits are ahead of upstream', async () => {
    const { repo } = createRepo('ahead')
    commitPluginContract(repo, [])
    const dshHome = createDshHome('ahead', {})
    writeFileSync(join(repo, 'LOCAL.md'), 'local\n')
    git(repo, 'add', 'LOCAL.md')
    git(repo, 'commit', '--quiet', '-m', 'local only')

    let applyCalls = 0
    const result = await updateMachine({
      repoPath: repo,
      dshHome,
      dryRun: false,
      pullRunner: async () => ({ ok: true, pulled: false }),
      applyRunner: async () => {
        applyCalls += 1
        return { exitCode: 0 }
      },
    })

    assert.equal(result.ok, false)
    assert.equal(result.repo.ahead, 1)
    assert.ok(result.reasons.some((reason) => reason.includes('分叉')))
    assert.equal(applyCalls, 0)
  })
})

describe('updateMachine execution', () => {
  it('pulls, applies, masks secrets and reports the restart note', async () => {
    const { repo, origin } = createRepo('run-ok')
    commitPluginContract(repo, ['dsh-syn-config', 'plugin-a'])
    const dshHome = createDshHome('run-ok', { 'dsh-syn-config': '*', 'plugin-a': '*' })
    advanceOrigin(origin, repo)
    const headBefore = git(repo, 'rev-parse', 'HEAD')
    const incomingSha = git(repo, 'rev-parse', '@{u}')

    let applyOptions
    const result = await updateMachine({
      repoPath: repo,
      dshHome,
      dryRun: false,
      applyTimeoutMs: 1234,
      pullRunner: async (options) => {
        assert.equal(options.dryRun, false)
        return {
          ok: true,
          pulled: true,
          before: headBefore,
          after: incomingSha,
          incomingCommits: 1,
          mirrors: [{ name: 'Skills', applied: true, unchanged: [], planned: { added: [], updated: [], deleted: [] } }],
        }
      },
      applyRunner: async (command, options) => {
        applyOptions = { command, options }
        return { exitCode: 0, stdout: 'ok __SECRET__', stderr: '' }
      },
    })

    assert.equal(result.ok, true)
    assert.equal(result.pull.ok, true)
    assert.equal(result.pull.pulled, true)
    assert.equal(result.pull.before, headBefore)
    assert.equal(result.pull.after, incomingSha)
    assert.equal(result.pull.incomingCommits, 1)
    assert.equal(result.apply.ran, true)
    assert.equal(result.apply.ok, true)
    assert.equal(result.apply.exitCode, 0)
    assert.equal(result.apply.timedOut, false)
    assert.ok(!result.apply.tail.includes('abc123'))
    assert.ok(result.apply.tail.includes('__SECRET__'))
    assert.ok(result.notes.some((note) => note.includes('重启')))

    assert.deepEqual(
      applyOptions.command,
      applyInvocation({ platform: process.platform, repoPath: repo }).command,
    )
    assert.equal(applyOptions.options.cwd, repo)
    assert.equal(applyOptions.options.timeoutMs, 1234)
    assert.equal(applyOptions.options.shell, false)
    assert.equal(applyOptions.options.env.HOME, homedir())
    assert.equal(applyOptions.options.env.DSH_HOME, dshHome)
    assert.equal(applyOptions.options.env.DSH_PROFILE, 'desktop')
  })

  it('keeps the tail and does not retry when apply fails', async () => {
    const { repo } = createRepo('apply-fail')
    commitPluginContract(repo, [])
    const dshHome = createDshHome('apply-fail', {})

    let applyCalls = 0
    const result = await updateMachine({
      repoPath: repo,
      dshHome,
      dryRun: false,
      pullRunner: async () => ({ ok: true, pulled: false, incomingCommits: 0 }),
      applyRunner: async () => {
        applyCalls += 1
        return { exitCode: 2, stdout: 'step one\nstep two failed', stderr: 'fatal: install' }
      },
    })

    assert.equal(result.ok, false)
    assert.equal(result.apply.ok, false)
    assert.equal(result.apply.exitCode, 2)
    assert.equal(result.apply.ran, true)
    assert.ok(result.apply.tail.includes('step two failed'))
    assert.ok(result.apply.tail.includes('fatal: install'))
    assert.equal(applyCalls, 1)
    assert.ok(result.warnings.some((warning) => warning.includes('apply 失败')))
  })

  it('marks a timed-out apply as failed without retrying', async () => {
    const { repo } = createRepo('apply-timeout')
    commitPluginContract(repo, [])
    const dshHome = createDshHome('apply-timeout', {})

    let applyCalls = 0
    const result = await updateMachine({
      repoPath: repo,
      dshHome,
      dryRun: false,
      pullRunner: async () => ({ ok: true, pulled: false, incomingCommits: 0 }),
      applyRunner: async () => {
        applyCalls += 1
        return { exitCode: null, stdout: 'partial', stderr: '', timedOut: true }
      },
    })

    assert.equal(result.ok, false)
    assert.equal(result.apply.timedOut, true)
    assert.equal(result.apply.ok, false)
    assert.equal(result.apply.exitCode, null)
    assert.equal(applyCalls, 1)
    assert.ok(result.warnings.some((warning) => warning.includes('超时')))
  })

  it('stops before apply when the pull fails', async () => {
    const { repo } = createRepo('pull-fail')
    commitPluginContract(repo, [])
    const dshHome = createDshHome('pull-fail', {})

    let applyCalls = 0
    const result = await updateMachine({
      repoPath: repo,
      dshHome,
      dryRun: false,
      pullRunner: async () => ({ ok: false, pulled: false, warnings: ['diverged'] }),
      applyRunner: async () => {
        applyCalls += 1
        return { exitCode: 0 }
      },
    })

    assert.equal(result.ok, false)
    assert.equal(result.pull.ok, false)
    assert.equal(result.apply, null)
    assert.equal(applyCalls, 0)
    assert.ok(result.warnings.some((warning) => warning.includes('拉取失败')))
  })
})

describe('update machine safety', () => {
  it('never mentions the forbidden push helper', async () => {
    const { readFile } = await import('node:fs/promises')
    const source = await readFile(modulePath, 'utf8')
    assert.ok(!source.includes('pushRepo'))
  })
})
