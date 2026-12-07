const META = '.creatorzz'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const REFERENCE = /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/

const parent = dir => {
  const trimmed = dir.replace(/\/+$/, '')
  const cut = trimmed.lastIndexOf('/')
  return cut <= 0 ? (trimmed === '' ? null : '/') : trimmed.slice(0, cut)
}

const join = (dir, name) => (dir === '/' ? `/${name}` : `${dir}/${name}`)

async function readJSON($, path) {
  try {
    const value = JSON.parse(await $.fs.read(path))
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

const safeID = value => (typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null)
const safeReference = value => (typeof value === 'string' && REFERENCE.test(value) ? value : null)

// Walks up from the cwd to the git root (or `/`); the nearest `.creatorzz/` wins. Local files only, no network.
async function findLink($, cwd) {
  for (let dir = cwd; dir; dir = parent(dir)) {
    const meta = join(dir, META)
    const session = join(meta, 'session.json')
    if (await $.fs.exists(session)) {
      const briefing = (await $.fs.exists(join(dir, 'CREATORZZ.md'))) ? join(dir, 'CREATORZZ.md') : join(meta, 'CREATORZZ.md')
      const value = await readJSON($, session)
      return { kind: 'session', dir, briefing, session: safeID(value.session_id), reference: safeReference(value.project?.reference) }
    }
    const manifest = join(meta, 'project.json')
    if (await $.fs.exists(manifest)) {
      const value = await readJSON($, manifest)
      return { kind: 'project', dir, manifest, project: safeID(value.project_id), reference: safeReference(value.reference) }
    }
    if (await $.fs.exists(join(dir, '.git'))) return null
  }
  return null
}

function pointer(link) {
  if (link.kind === 'session') {
    const project = link.reference ? ` of project ${link.reference}` : ''
    const id = link.session ? ` (session ${link.session})` : ''
    return [
      `creatorzz: ${link.dir} holds an open CreatorZZ step session${project}${id}.`,
      `The briefing and step pack are in ${link.briefing}.`,
      'When the user asks to work on the step (or says /creatorzz step), use the creatorzz skill: it loads the step pack',
      'through the CreatorZZ connector, pulls inputs and saves results to the step.',
    ].join(' ')
  }
  const project = link.reference ? ` project ${link.reference}` : ''
  const id = link.project ? ` (project id ${link.project})` : ''
  return [
    `creatorzz: ${link.dir} is a repository linked to CreatorZZ${project}${id} through ${link.manifest}.`,
    'No step session is open here. To work on a step, start it with "Openen in Claude" on that step in the CreatorZZ',
    'app, or name the step and use the creatorzz skill (/creatorzz step <step>).',
  ].join(' ')
}

export function register(on) {
  on('classic.SessionStart', async ($, e, next) => {
    const result = (await next(e)) ?? {}
    const link = e.cwd ? await findLink($, e.cwd).catch(() => null) : null
    if (!link) return result
    return { ...result, additionalContext: [...(result.additionalContext ?? []), pointer(link)] }
  })
}
