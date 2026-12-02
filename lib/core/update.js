/**
 * Daily update: plan first, then execute.
 *
 * Contract:
 *
 *   - a dry run is read-only. It reports repository facts, the pull plan, the
 *     live profile's plugin contract and the two files `apply.sh` needs.
 *   - a real run guards first — main branch, clean worktree, no local commits
 *     ahead of upstream — then pulls with `--ff-only`, then runs the
 *     repository's `apply.sh --yes` so plugins and deployed settings catch up.
 *   - a failed pull stops before apply; a failed or timed-out apply is
 *     reported once and never retried.
 *   - apply output is kept only as a tail, with every secret value from
 *     `secrets.env` replaced by its placeholder before it is returned.
 *
 * @module dsh-syn-config/core/update
 */

import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'

import { findGit, isDirectory, resolveDshHome } from './env.js'
import { isFile, readTextFile, redactText } from './files.js'
import { runGit } from './git.js'
import { pullRepo } from './pull.js'
import { loadSecrets } from './secrets.js'
import { expandPath, isProfileLocalChange } from './status.js'

/** Only the end of an apply log is useful, and only the end is kept. */
const MAX_TAIL = 4000

/** Bound the in-memory capture before the tail is taken. */
const CAPTURE_KEEP = 16_384

/** How many incoming commits a plan lists before truncating. */
const MAX_INCOMING = 20

/**
 * The command that runs the repository's apply script on this platform.
 *
 * POSIX runs `bash scripts/apply.sh`; Windows goes through `cmd.exe` because
 * `apply.cmd` is a batch file. The argument vector is explicit either way and
 * the caller never enables a shell.
 *
 * @param {{ platform?: NodeJS.Platform, repoPath: string }} options
 * @returns {{ command: string[], shell: false }}
 */
export function applyInvocation({ platform = process.platform, repoPath } = {}) {
  const base = typeof repoPath === 'string' ? repoPath : ''
  if (platform === 'win32') {
    const script = `${win32.join(base, 'scripts', 'win', 'apply.cmd')} --yes`
    return { command: ['cmd.exe', '/d', '/s', '/c', script], shell: false }
  }
  return { command: ['bash', posix.join(base, 'scripts', 'apply.sh'), '--yes'], shell: false }
}

/** Last non-empty line of a command's stderr, for one-line reasons. */
function lastLine(text) {
  const lines = String(text ?? '').trim().split(/\r?\n/u).filter((line) => line.trim() !== '')
  return lines.length === 0 ? '' : lines[lines.length - 1]
}

/** One sentence for a failed git read. */
function describeFailure(result) {
  if (result.missing) return 'git 未安装或不在 PATH 上'
  if (result.timedOut) return 'git 超时'
  return lastLine(result.stderr) || `git exit ${result.status ?? 'unknown'}`
}

/** Parse `git log --format=%H%x09%s` into `{ sha, subject }` rows. */
function parseIncoming(stdout) {
  const commits = []
  for (const line of String(stdout ?? '').split(/\r?\n/u)) {
    if (line.trim() === '') continue
    const tab = line.indexOf('\t')
    const sha = (tab === -1 ? line : line.slice(0, tab)).trim()
    if (sha === '') continue
    commits.push({ sha, subject: tab === -1 ? '' : line.slice(tab + 1) })
  }
  return commits
}

/** Json file content plus whether the file existed, never throwing. */
function readJson(path) {
  const text = readTextFile(path)
  if (text === null) return { present: false, value: null }
  try {
    return { present: true, value: JSON.parse(text) }
  } catch {
    return { present: true, value: null }
  }
}

/**
 * Read the checkout facts an update guard needs.
 *
 * Every git read failure becomes a reason or a warning; this function never
 * throws, so the tool layer can report a broken checkout as data.
 *
 * @param {{ repoPath: string, gitPath: string, timeoutMs: number }} options
 * @returns {Promise<{ repo: { present: boolean, branch: string, clean: boolean, ahead: number, behind: number, incoming: { sha: string, subject: string }[] }, problems: string[], warnings: string[], fatal: boolean }>}
 */
async function readRepoFacts({ repoPath, gitPath, timeoutMs }) {
  const repo = { present: false, branch: '', clean: true, ahead: 0, behind: 0, incoming: [] }
  const problems = []
  const warnings = []

  if (!isDirectory(repoPath)) {
    problems.push(`仓库不存在：${repoPath}`)
    return { repo, problems, warnings, fatal: true }
  }
  repo.present = true

  const inside = await runGit(['-C', repoPath, 'rev-parse', '--is-inside-work-tree'], { gitPath, timeoutMs })
  if (!inside.ok) {
    problems.push(`无法读取仓库：${describeFailure(inside)}`)
    return { repo, problems, warnings, fatal: true }
  }
  if (inside.stdout.trim() !== 'true') {
    problems.push(`${repoPath} 不是 git 工作区`)
    return { repo, problems, warnings, fatal: true }
  }

  const branch = await runGit(['-C', repoPath, 'rev-parse', '--abbrev-ref', 'HEAD'], { gitPath, timeoutMs })
  if (!branch.ok) {
    problems.push(`无法读取当前分支：${describeFailure(branch)}`)
  } else {
    const name = branch.stdout.trim()
    if (name === '' || name === 'HEAD') {
      problems.push('HEAD 处于 detached 状态，update 需要位于 main 分支')
    } else {
      repo.branch = name
      if (name !== 'main') problems.push(`当前分支是 ${name}，不是 main`)
    }
  }

  const status = await runGit(
    ['-C', repoPath, 'status', '--porcelain', '--untracked-files=normal'],
    { gitPath, timeoutMs },
  )
  if (!status.ok) {
    problems.push(`无法读取工作区状态：${describeFailure(status)}`)
  } else {
    const changed = status.stdout.split(/\r?\n/u).filter((line) => line.trim() !== '')
    // The five profile settings files are local by design and never synced, so
    // they must not block an update; everything else must be committed.
    const profileLocal = changed.filter((line) => isProfileLocalChange(line)).length
    repo.clean = changed.length === profileLocal
    if (!repo.clean) problems.push(`工作区不干净（${changed.length - profileLocal} 个变更）`)
    if (profileLocal > 0) warnings.push(`另有 ${profileLocal} 个 profile 设置文件按约定不推送`)
  }

  // Without a branch there is no upstream to compare with; the reasons above
  // already explain why the update cannot proceed.
  if (repo.branch === '') return { repo, problems, warnings, fatal: false }

  const upstream = await runGit(
    ['-C', repoPath, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'],
    { gitPath, timeoutMs },
  )
  if (!upstream.ok) {
    problems.push('没有配置上游分支（git branch --set-upstream-to=origin/main）')
    return { repo, problems, warnings, fatal: false }
  }

  const counts = await runGit(
    ['-C', repoPath, 'rev-list', '--left-right', '--count', '@{u}...HEAD'],
    { gitPath, timeoutMs },
  )
  if (!counts.ok) {
    problems.push(`无法读取与上游的差异：${describeFailure(counts)}`)
    return { repo, problems, warnings, fatal: false }
  }
  const [behindText = '0', aheadText = '0'] = counts.stdout.trim().split(/\s+/u)
  repo.behind = Number.parseInt(behindText, 10) || 0
  repo.ahead = Number.parseInt(aheadText, 10) || 0
  if (repo.ahead > 0) {
    problems.push(`本地领先上游 ${repo.ahead} 个提交（已分叉；update 只做 fast-forward）`)
  }

  const log = await runGit(
    ['-C', repoPath, 'log', `--format=%H%x09%s`, `--max-count=${MAX_INCOMING}`, 'HEAD..@{u}'],
    { gitPath, timeoutMs },
  )
  if (!log.ok) {
    warnings.push(`无法读取待拉取提交列表：${describeFailure(log)}`)
  } else {
    repo.incoming = parseIncoming(log.stdout)
  }

  return { repo, problems, warnings, fatal: false }
}

/**
 * Compare the plugin contract in the repository with the live profile.
 *
 * Only names cross machines: the repository says which plugins must exist,
 * while the live `package.json` dependencies say which ones this machine
 * already has. Versions are deliberately not compared.
 *
 * @param {{ repoPath: string, dshHome: string, profile: string }} options
 * @returns {{ missingPlugins: string[], secrets: { envPresent: boolean, cordisPresent: boolean }, warnings: string[], notes: string[] }}
 */
function inspectProfile({ repoPath, dshHome, profile }) {
  const warnings = []
  const notes = []

  const contract = readJson(join(repoPath, 'profiles', profile, 'plugins.json'))
  let registry = []
  if (contract.value !== null && Array.isArray(contract.value.registry)) {
    registry = contract.value.registry.filter((name) => typeof name === 'string' && name !== '')
  } else if (contract.present) {
    warnings.push(`plugins.json 无法解析或缺少 registry：${join(repoPath, 'profiles', profile, 'plugins.json')}`)
  } else {
    notes.push('仓库没有 plugins.json，跳过插件契约检查')
  }

  const live = readJson(join(dshHome, 'profiles', profile, 'package.json'))
  const dependencies = live.value !== null && typeof live.value.dependencies === 'object' && live.value.dependencies !== null
    ? live.value.dependencies
    : {}
  if (!live.present && registry.length > 0) {
    warnings.push(`未找到 live package.json：${join(dshHome, 'profiles', profile, 'package.json')}`)
  }
  const missingPlugins = registry.filter((name) => !Object.prototype.hasOwnProperty.call(dependencies, name))

  const envPath = join(dshHome, 'secrets.env')
  const cordisPath = join(dshHome, 'profiles', profile, 'cordis.patch.yml')
  const envPresent = isFile(envPath)
  const cordisPresent = isFile(cordisPath)
  if (!envPresent) warnings.push(`未找到 secrets.env：${envPath}（apply 无法注入密钥）`)
  if (!cordisPresent) warnings.push(`未找到 live cordis.patch.yml：${cordisPath}`)
  if (missingPlugins.length > 0) {
    warnings.push(`缺少 ${missingPlugins.length} 个契约插件：${missingPlugins.slice(0, 5).join(', ')}（apply 会补装）`)
  }

  return { missingPlugins, secrets: { envPresent, cordisPresent }, warnings, notes }
}

/** A pull result may carry arrays (planned) or counts; normalise to counts. */
function countEntries(value) {
  if (Array.isArray(value)) return value.length
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * Flatten a `pullRepo` result into the update contract.
 *
 * `pullRepo` reports planned mirrors as arrays; the update surface only needs
 * the counts, and a dry-run never claims something was pulled.
 *
 * @param {object} raw
 * @param {{ dryRun: boolean }} options
 * @returns {{ ok: boolean, pulled: boolean, before: string, after: string, incomingCommits: number, mirrors: { name: string, added: number, updated: number, deleted: number }[], warnings: string[] }}
 */
function summarizePull(raw, { dryRun }) {
  const value = raw ?? {}
  const mirrors = Array.isArray(value.mirrors)
    ? value.mirrors.map((mirror) => ({
      name: String(mirror?.name ?? ''),
      added: countEntries(mirror?.planned?.added ?? mirror?.added),
      updated: countEntries(mirror?.planned?.updated ?? mirror?.updated),
      deleted: countEntries(mirror?.planned?.deleted ?? mirror?.deleted),
    }))
    : []
  const incomingCommits = Number.isInteger(value.incomingCommits) && value.incomingCommits >= 0
    ? value.incomingCommits
    : Array.isArray(value.incomingSubjects) ? value.incomingSubjects.length : 0
  return {
    ok: value.ok === true,
    pulled: dryRun ? false : value.pulled === true,
    before: String(value.before ?? ''),
    after: String(value.after ?? ''),
    incomingCommits,
    mirrors,
    warnings: Array.isArray(value.warnings) ? value.warnings.map((warning) => String(warning)) : [],
  }
}

/** Replace secret values with placeholders, then mask credential-looking tokens. */
function maskSecrets(text, secrets) {
  let output = redactText(String(text ?? ''), secrets)
  output = output.replace(/(Bearer\s+)([A-Za-z0-9._-]{8,})/gu, (_match, prefix, token) => `${prefix}${token.slice(0, 4)}***`)
  output = output.replace(/sk-[A-Za-z0-9_-]{8,}/gu, (match) => `${match.slice(0, 4)}***`)
  return output
}

/** Keep the end of an apply log, with secrets already masked. */
function buildTail(stdout, stderr, secrets) {
  const combined = [stdout, stderr]
    .filter((part) => typeof part === 'string' && part !== '')
    .join('\n')
  return maskSecrets(combined, secrets).slice(-MAX_TAIL)
}

/**
 * Default apply runner: spawn the apply script and capture a bounded tail.
 *
 * `spawn` is used instead of a shell string so the argument vector is exact on
 * both platforms; a timeout kills the child and is reported as data.
 *
 * @param {string[]} command
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number, shell?: boolean }} [options]
 * @returns {Promise<{ exitCode: number | null, stdout: string, stderr: string, timedOut: boolean }>}
 */
function spawnApply(command, options = {}) {
  const { cwd, env, timeoutMs = 600_000, shell = false } = options

  return new Promise((resolve) => {
    let child
    try {
      child = spawn(command[0], command.slice(1), {
        cwd,
        env: env ?? process.env,
        shell,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolve({ exitCode: null, stdout: '', stderr: String(error?.message ?? error), timedOut: false })
      return
    }

    let settled = false
    let timedOut = false
    let timer
    const finish = (value) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      resolve(value)
    }

    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk) => {
      stdout = (stdout + chunk.toString()).slice(-CAPTURE_KEEP)
    })
    child.stderr?.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-CAPTURE_KEEP)
    })
    child.on('error', (error) => {
      finish({ exitCode: null, stdout, stderr: stderr || String(error?.message ?? error), timedOut })
    })
    child.on('close', (code) => {
      finish({ exitCode: typeof code === 'number' ? code : null, stdout, stderr, timedOut })
    })

    timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      // A child that ignores SIGTERM must not leave the promise pending.
      setTimeout(() => {
        if (!settled) child.kill('SIGKILL')
      }, 5000).unref?.()
    }, timeoutMs)
  })
}

/** The shape every early return starts from, so the contract stays stable. */
function emptyResult({ dryRun, repoPath, profile }) {
  return {
    ok: false,
    dryRun,
    repoPath,
    profile,
    reasons: [],
    repo: { present: false, branch: '', clean: true, ahead: 0, behind: 0, incoming: [] },
    missingPlugins: [],
    secrets: { envPresent: false, cordisPresent: false },
    pull: null,
    apply: null,
    warnings: [],
    notes: [],
  }
}

/**
 * Plan, then optionally execute, the daily update of one machine.
 *
 * @param {{
 *   repoPath: string,
 *   dshHome?: string,
 *   profile?: string,
 *   dryRun?: boolean,
 *   timeoutMs?: number,
 *   applyTimeoutMs?: number,
 *   platform?: NodeJS.Platform,
 *   gitPath?: string,
 *   pullRunner?: (options: object) => Promise<object>,
 *   applyRunner?: (command: string[], options: object) => Promise<{ exitCode: number | null, stdout?: string, stderr?: string, timedOut?: boolean }>,
 * }} options
 * @returns {Promise<{
 *   ok: boolean, dryRun: boolean, repoPath: string, profile: string,
 *   reasons: string[],
 *   repo: { present: boolean, branch: string, clean: boolean, ahead: number, behind: number, incoming: { sha: string, subject: string }[] },
 *   missingPlugins: string[], secrets: { envPresent: boolean, cordisPresent: boolean },
 *   pull: object | null,
 *   apply: object | null,
 *   warnings: string[], notes: string[],
 * }>}
 */
export async function updateMachine(options = {}) {
  const {
    repoPath: explicitRepoPath,
    dshHome: explicitDshHome,
    profile = 'desktop',
    dryRun = true,
    timeoutMs = 15_000,
    applyTimeoutMs = 600_000,
    platform = process.platform,
    gitPath = findGit() ?? 'git',
    pullRunner = pullRepo,
    applyRunner = spawnApply,
  } = options

  const configured = typeof explicitRepoPath === 'string' && explicitRepoPath.trim() !== ''
  const repoPath = configured ? expandPath(explicitRepoPath) : ''
  const dshHome = resolveDshHome(explicitDshHome)
  const result = emptyResult({ dryRun, repoPath, profile })

  if (!configured) {
    result.reasons.push('未配置 repoPath：请指向 dsh-config 仓库')
    return result
  }

  let facts
  try {
    facts = await readRepoFacts({ repoPath, gitPath, timeoutMs })
  } catch (error) {
    facts = {
      repo: { present: true, branch: '', clean: true, ahead: 0, behind: 0, incoming: [] },
      problems: [`读取仓库状态失败：${String(error?.message ?? error)}`],
      warnings: [],
      fatal: true,
    }
  }

  if (facts.fatal) {
    result.repo = facts.repo
    result.reasons.push(...facts.problems)
    result.warnings.push(...facts.warnings)
    return result
  }

  // A dry-run pull fetches, so the checkout facts are refreshed afterwards to
  // report the remote-tracking state this run just saw, not the stale one.
  let pullPlan
  let pullPlanError = ''
  if (dryRun) {
    try {
      pullPlan = await pullRunner({ repoPath, dshHome, profile, dryRun: true, timeoutMs, gitPath })
    } catch (error) {
      pullPlanError = String(error?.message ?? error)
    }
    if (pullPlan !== null && pullPlan !== undefined && pullPlan.ok !== false) {
      try {
        const refreshed = await readRepoFacts({ repoPath, gitPath, timeoutMs })
        if (!refreshed.fatal) facts = refreshed
      } catch {
        // Keep the first read; a refresh failure must not erase the plan.
      }
    }
  }

  result.repo = facts.repo
  result.reasons.push(...facts.problems)
  result.warnings.push(...facts.warnings)

  const inspected = inspectProfile({ repoPath, dshHome, profile })
  result.missingPlugins = inspected.missingPlugins
  result.secrets = inspected.secrets
  result.warnings.push(...inspected.warnings)
  result.notes.push(...inspected.notes)

  if (dryRun) {
    if (pullPlanError !== '') {
      result.warnings.push(`无法生成拉取计划：${pullPlanError}`)
    } else if (pullPlan !== null && pullPlan !== undefined) {
      result.pull = summarizePull(pullPlan, { dryRun: true })
      result.warnings.push(...result.pull.warnings)
    }
    result.ok = result.reasons.length === 0
    if (result.ok) result.notes.push('dry run：未执行 pull / apply')
    return result
  }

  // Guard first: a dirty tree or a divergence stops before anything mutates.
  if (result.reasons.length > 0) return result

  let pullResult
  try {
    pullResult = await pullRunner({ repoPath, dshHome, profile, dryRun: false, timeoutMs, gitPath })
  } catch (error) {
    result.warnings.push(`拉取失败：${String(error?.message ?? error)}`)
    return result
  }
  if (pullResult === null || pullResult === undefined) {
    result.warnings.push('拉取失败：pull 没有返回结果')
    return result
  }
  result.pull = summarizePull(pullResult, { dryRun: false })
  result.warnings.push(...result.pull.warnings)
  if (pullResult.ok !== true) {
    result.warnings.push('拉取失败（git pull --ff-only）；未执行 apply，也不会强制合并')
    return result
  }
  if (result.pull.pulled) {
    const before = result.pull.before.slice(0, 7)
    const after = result.pull.after.slice(0, 7)
    result.notes.push(`已拉取 ${result.pull.incomingCommits} 个提交（${before} → ${after}）`)
  }

  const invocation = applyInvocation({ platform, repoPath })
  const secretEntries = loadSecrets(join(dshHome, 'secrets.env'))
  const applyEnv = { ...process.env, HOME: homedir(), DSH_HOME: dshHome, DSH_PROFILE: profile }

  let outcome
  try {
    outcome = await applyRunner(invocation.command, {
      cwd: repoPath,
      env: applyEnv,
      timeoutMs: applyTimeoutMs,
      shell: invocation.shell,
    })
  } catch (error) {
    outcome = { exitCode: null, stdout: '', stderr: `执行失败：${String(error?.message ?? error)}`, timedOut: false }
  }

  const exitCode = typeof outcome?.exitCode === 'number' ? outcome.exitCode : null
  const timedOut = outcome?.timedOut === true
  result.apply = {
    ran: true,
    ok: !timedOut && exitCode === 0,
    exitCode,
    command: invocation.command,
    timedOut,
    tail: buildTail(outcome?.stdout, outcome?.stderr, secretEntries),
  }

  if (!result.apply.ok) {
    result.warnings.push(timedOut
      ? `apply 超时（${applyTimeoutMs} ms），已终止且不会重试`
      : `apply 失败（exit ${exitCode ?? 'unknown'}），不会重试`)
    return result
  }

  result.ok = true
  result.notes.push('apply 完成；需重启 DSH 才生效')
  return result
}
