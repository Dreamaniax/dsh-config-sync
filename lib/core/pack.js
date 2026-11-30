/**
 * Snapshot this machine into the repository (`pack.sh` in Node).
 *
 * What one snapshot covers, exactly as the shell script does:
 *
 *   ~/.dsh/skills            → <repo>/skills
 *   ~/.agents/skills         → <repo>/agents-skills
 *   ~/.dsh/profiles/<p>/.dsh-market → <repo>/profiles/<p>/.dsh-market
 *   ~/.dsh/AGENTS.md         → <repo>/AGENTS.md
 *   <repo>/MANIFEST.md       regenerated (machine-independent)
 *   <repo>/MANIFEST.local.md regenerated (gitignored: host/time/platform)
 *
 * Deliberately NOT uploaded any more: the five profile settings files
 * (`package.json`, `cordis.patch.yml`, `cordis.yml`, `pnpm-lock.yaml`,
 * `pnpm-workspace.yaml`) and `~/.dsh/learning/scripts` → `<repo>/weekly`.
 * Those are machine-local; the repository keeps its history-only weekly/
 * copy and the profile files it already tracked.
 *
 * One deliberate safety change over the shell version: deletions are
 * *reported*, never performed, unless `allowDelete` is true. A machine that
 * happens to be missing a skill must not delete it from the repository and
 * therefore from every other machine.
 *
 * @module dsh-syn-config/core/pack
 */

import { existsSync, readdirSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'

import { resolveAgentsHome, resolveDshHome } from './env.js'
import { isFile, readTextFile, writeFileAtomic } from './files.js'
import { mirrorDir } from './mirror.js'

/** Files mirrored from the profile directory; everything else stays local. */
// Machine-local marketplace churn: only real settings (state.json) travel.
const MARKET_EXCLUDE = ['log.ndjson', 'drain.ndjson', 'pending-updates.json', 'discovery-*.json', 'hot-*.yml', '*.journal']

/** Count immediate subdirectories (0 when the path is missing). */
function countDirs(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).length
  } catch {
    return 0
  }
}

/** MANIFEST.md content, matching the shell script's shape. */
function manifestBody(profile, skills, agentsSkills, packageJsonText) {
  let dependencyBlock = '{}'
  const match = packageJsonText === null ? null : packageJsonText.match(/"dependencies"\s*:\s*\{[\s\S]*?\n {2}\}/u)
  if (match !== null) dependencyBlock = match[0]
  return [
    '# 配置快照（内容跨机一致，机器信息见本地 MANIFEST.local.md）',
    '',
    `- profile：${profile}`,
    `- 技能数：${skills}`,
    `- 跨 agent 技能数：${agentsSkills}`,
    '',
    '## 已安装插件',
    '```json',
    dependencyBlock,
    '```',
    '',
  ].join('\n')
}

/** MANIFEST.local.md content (gitignored). */
function localManifestBody(profile) {
  const now = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
  return [
    '# 本机快照信息（.gitignore，不提交）',
    `- 生成时间：${stamp}`,
    `- 来源平台：${process.platform}-${process.arch}`,
    `- 来源主机：${hostname()}`,
    `- profile：${profile}`,
    '',
  ].join('\n')
}

/**
 * Build (and optionally write) one snapshot.
 *
 * @param {{ repoPath: string, dshHome?: string, agentsHome?: string, profile?: string, dryRun?: boolean, allowDelete?: boolean, includeMarket?: boolean }} options
 */
export function snapshot(options) {
  const {
    repoPath,
    dshHome: explicitHome,
    agentsHome: explicitAgents,
    profile = process.env.DSH_PROFILE ?? 'desktop',
    dryRun = true,
    allowDelete = false,
    includeMarket = true,
  } = options

  const dshHome = resolveDshHome(explicitHome)
  const agentsHome = resolveAgentsHome(explicitAgents)
  const profileDir = join(dshHome, 'profiles', profile)
  const repoProfile = join(repoPath, 'profiles', profile)
  const warnings = []
  const changes = { added: [], updated: [], deleted: [], files: [] }
  const mirrors = []

  // --- skills / agents-skills (deletions only when explicitly allowed) -----
  for (const [name, src, dst] of [
    ['skills', join(dshHome, 'skills'), join(repoPath, 'skills')],
    ['agents-skills', join(agentsHome, 'skills'), join(repoPath, 'agents-skills')],
  ]) {
    if (!existsSync(src)) continue
    // Always plan with delete enabled so the report can name what pack.sh
    // would have removed; only `allowDelete` actually removes anything.
    const result = mirrorDir(src, dst, { dryRun: true, delete: true })
    mirrors.push({ name, src, dst, added: result.planned.added, updated: result.planned.updated, deleted: result.planned.deleted })
    if (!allowDelete && result.planned.deleted.length > 0) {
      warnings.push(`${name}: ${result.planned.deleted.length} entr(ies) exist only in the repository — kept (pass allow_delete to mirror pack.sh's --delete behaviour)`)
    }
    changes.added.push(...result.planned.added)
    changes.updated.push(...result.planned.updated)
  }

  // --- .dsh-market ----------------------------------------------------------
  // Synced by default so both paths (this plugin and scripts/pack.sh) write
  // the same tree; log.ndjson stays local. The machine-local caches are
  // already gitignored. The five profile settings files are deliberately not
  // uploaded: they are local state, not shared configuration.
  const profileWrites = []
  const marketSrc = join(profileDir, '.dsh-market')
  if (!includeMarket && existsSync(marketSrc)) {
    warnings.push('.dsh-market/ skipped (include_market: false); its log.ndjson never travels')
  }
  if (includeMarket && existsSync(marketSrc)) {
    const marketDst = join(repoProfile, '.dsh-market')
    const result = mirrorDir(marketSrc, marketDst, { dryRun: true, delete: false, exclude: MARKET_EXCLUDE })
    mirrors.push({ name: '.dsh-market', src: marketSrc, dst: marketDst, added: result.planned.added, updated: result.planned.updated, deleted: [] })
    changes.added.push(...result.planned.added.map((entry) => `.dsh-market/${entry}`))
    changes.updated.push(...result.planned.updated.map((entry) => `.dsh-market/${entry}`))
  }

  // --- AGENTS.md ------------------------------------------------------------
  const agentsSource = join(dshHome, 'AGENTS.md')
  const agentsTarget = join(repoPath, 'AGENTS.md')
  if (isFile(agentsSource)) {
    const sourceText = readTextFile(agentsSource)
    if (sourceText !== readTextFile(agentsTarget)) {
      profileWrites.push({ name: 'AGENTS.md', text: sourceText, absolute: agentsTarget })
      changes.updated.push('AGENTS.md')
      changes.files.push('AGENTS.md')
    }
  }

  // --- MANIFEST -------------------------------------------------------------
  if (allowDelete) changes.deleted.push(...mirrors.flatMap((mirror) => mirror.deleted))

  /** Counts and body must describe the repository as it will be after writing. */
  const buildManifest = () => {
    const packageJsonText = readTextFile(join(repoProfile, 'package.json'))
    const skillsCount = countDirs(join(repoPath, 'skills'))
    const agentsSkillsCount = countDirs(join(repoPath, 'agents-skills'))
    return {
      skills: skillsCount,
      agentsSkills: agentsSkillsCount,
      text: manifestBody(profile, skillsCount, agentsSkillsCount, packageJsonText),
    }
  }

  if (dryRun) {
    const planned = buildManifest()
    const manifestChanged = readTextFile(join(repoPath, 'MANIFEST.md')) !== planned.text
    if (manifestChanged) {
      changes.updated.push('MANIFEST.md')
      changes.files.push('MANIFEST.md')
    }
    return {
      ok: true,
      dryRun: true,
      repoPath,
      profile,
      changes,
      mirrors,
      manifest: { changed: manifestChanged, skills: planned.skills, agentsSkills: planned.agentsSkills },
      warnings,
    }
  }

  for (const mirror of mirrors) {
    if (mirror.name === '.dsh-market') {
      mirrorDir(mirror.src, mirror.dst, { dryRun: false, delete: false, exclude: MARKET_EXCLUDE })
      continue
    }
    mirrorDir(mirror.src, mirror.dst, { dryRun: false, delete: allowDelete })
  }
  for (const write of profileWrites) {
    const target = write.absolute ?? join(repoPath, 'profiles', profile, write.name)
    writeFileAtomic(target, write.text, { mode: 0o644 })
  }

  const finalManifest = buildManifest()
  const manifestChanged = readTextFile(join(repoPath, 'MANIFEST.md')) !== finalManifest.text
  if (manifestChanged) {
    writeFileAtomic(join(repoPath, 'MANIFEST.md'), finalManifest.text, { mode: 0o644 })
    changes.updated.push('MANIFEST.md')
    changes.files.push('MANIFEST.md')
  }
  writeFileAtomic(join(repoPath, 'MANIFEST.local.md'), localManifestBody(profile), { mode: 0o644 })

  return {
    ok: true,
    dryRun: false,
    repoPath,
    profile,
    changes,
    mirrors,
    manifest: { changed: manifestChanged, skills: finalManifest.skills, agentsSkills: finalManifest.agentsSkills },
    warnings,
  }
}
