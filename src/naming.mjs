import { posix, win32 } from 'node:path';

const isRecord = obj => obj !== null && typeof obj === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(obj));

// Fail without echoing the proposed name. These checks cannot identify all personal data.
const unsafe = [
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}|¦∣│]/u,
  /\\|:\/|(?:^|[\s("'=])(?:~|\.{1,2})?\/|^[a-z]:/iu,
  /\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ASIA)[\w-]{8,}|Bearer\s+[\w.-]+/iu,
  /(?:password|passwd|token|api[ _-]?key|secret|密码|密钥|口令)\s*[:=]|-----BEGIN .*PRIVATE KEY-----/iu,
  /[^\s@]@[a-z0-9.-]+\.[a-z]{2,}/iu,
  /(?:^|\D)(?:1[3-9]\d{9}|\d{17}[\dX])(?:\D|$)/iu
];

function field(value) {
  if (typeof value !== 'string') throw new TypeError('Invalid title field');
  const normalized = value.normalize('NFKC');
  if (unsafe.some(re => re.test(normalized))) throw new TypeError('Invalid or sensitive title field');
  return value.normalize('NFC').trim().replace(/\s+/gu, ' ');
}

function directory(value) {
  value = value.replace(/^\\\\\?\\(?=[a-z]:\\)/i, '');
  const windows = /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(value);
  const path = windows ? win32 : posix;
  if (!path.isAbsolute(value)) return null;
  const normalized = path.normalize(value);
  const root = path.parse(normalized).root;
  if (normalized === root) return null;
  const key = windows ? normalized.toLowerCase() : normalized;
  return { key: key.endsWith(path.sep) ? key : key + path.sep,
    names: normalized.slice(root.length).split(path.sep).filter(Boolean) };
}

// A clause-final demonstrative can refer to a verified link. Keep a following
// name, colon or assignment intact so explicit declarations still take priority.
const projectPointer = /(?:(?:这个|该)项目|\bthis project\b)(?=\s*(?:[,，。.!！?？;；]|$))/iu;

// Only return the evidence category. The preview is never saved or logged.
export function projectEvidence(preview, candidate, linkedProject) {
  const name = field(candidate ?? '');
  const text = typeof preview === 'string' ? preview.normalize('NFC').trim().replace(/\s+/gu, ' ') : '';
  const pointer = linkedProject && projectPointer.exec(text);
  const declarations = pointer ? text.replace(projectPointer, '') : text;
  const markers = declarations.match(/项目|\bproject\b/giu) ?? [];
  if (markers.length > 1) return 'conflict';
  if (!name) {
    if (markers.length || pointer) return 'conflict';
    return !text || linkedProject || /codex:\/\/threads\//iu.test(text) ? 'unresolved' : 'absent';
  }
  const escaped = name.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
  const exact = new RegExp('(?<![A-Za-z0-9_.-])' + escaped + '(?![A-Za-z0-9_-])', 'iu');
  const match = exact.exec(text);
  if (!match) {
    if (markers.length) return 'conflict';
    if (pointer) {
      const clause = text.slice(0, pointer.index).split(/[,，。.!！?？;；]/u).at(-1);
      if (name !== linkedProject || /不|别|勿|无需|参考|对比|\b(?:not|never|unlike|compare)\b/iu.test(clause)) {
        return 'conflict';
      }
    }
    // A reference remains weaker than an explicit declaration. In particular
    // it cannot override a conflicting directory mapping.
    return name === linkedProject ? 'mentioned' : 'absent';
  }
  const before = text.slice(0, match.index).trimEnd();
  const after = text.slice(match.index + name.length).trimStart();
  if (/(?:参考|类似|例如|比如|对比|借鉴|仿照|不是|并非|such as|like|from)\s*[「“"'《]?$/iu.test(before)) return 'conflict';
  if (/^[」”"'》]?\s*(?:项目|project\b)/iu.test(after) ||
      /(?:项目(?:名(?:称)?)?|(?:^|\s)project(?: name)?)\s*(?:叫做|就是|名为|是|为|叫|is|named|[:：=])?\s*[「“"'《]?$/iu.test(before)) return 'declared';
  return markers.length ? 'conflict' : 'mentioned';
}

function projectName(explicit, cwd, { aliases, paths, genericNames }, { automatic, evidence, category }) {
  if (!isRecord(aliases) || !isRecord(paths) || !Array.isArray(genericNames)) {
    throw new TypeError('Invalid project configuration');
  }
  const generic = new Set(genericNames.map(name => field(name).toLowerCase()));
  const known = new Map();
  for (const [key, value] of Object.entries(aliases)) {
    const alias = field(key).toLowerCase();
    const label = field(value);
    if (!alias || !label || known.has(alias)) throw new TypeError('Invalid project alias');
    known.set(alias, label);
  }
  const resolve = (name, knownOnly = false) => {
    const raw = field(name);
    const short = raw.replace(/^\d{8}[-_. ]+/u, '').replace(/[-_. ]+v\d+(?:\.\d+)*$/iu, '').trim();
    const canonical = known.get(raw.toLowerCase()) ?? known.get(short.toLowerCase()) ??
      (knownOnly ? '' : short);
    if (generic.has(canonical.toLowerCase()) || /^(?:\.{1,2}|\d{8}|[a-z]:)$/iu.test(canonical)) return '';
    return canonical;
  };

  const specified = resolve(explicit);
  if (specified && (!automatic || evidence === 'declared')) return specified;
  const folder = directory(cwd);
  if (!folder) return evidence === 'absent' ? '' : specified;
  let best = '';
  let length = 0;
  for (const [prefix, value] of Object.entries(paths)) {
    const mapping = directory(prefix);
    if (!mapping || !field(value)) throw new TypeError('Invalid project path mapping');
    if (folder.key.startsWith(mapping.key) && mapping.key.length > length) {
      best = resolve(value);
      length = mapping.key.length;
    }
  }
  if (length) {
    if (evidence === 'mentioned' && specified && best !== specified) return '';
    return best;
  }
  if (specified && evidence !== 'absent') return specified;
  const { names } = folder;
  if (names.length === 2 && /^(?:home|users)$/i.test(names[0])) return '';
  // A known project can have nested source directories. Never use a parent's
  // arbitrary name (e.g. a user profile) as a fallback.
  for (const segment of names.toReversed()) {
    const project = resolve(segment, true);
    if (project) return project;
  }
  if (!automatic) return resolve(names.at(-1));
  // The proposal has no preview. The writer checks it again against live evidence.
  if (explicit || (evidence !== undefined && evidence !== 'absent') || generic.has(category.toLowerCase())) return '';
  return category;
}

// Approximate sidebar width in CJK character units. Never truncate a title.
function units(value) {
  return [...value].reduce((sum, c) => sum + (c.codePointAt(0) < 128 ? 0.5 : 1), 0);
}

export function buildTitle(input, { cwd, settings, projects, automatic = false, evidence }) {
  const allowed = automatic ? ['ready', 'topic', 'project', 'category'] : ['ready', 'topic', 'project'];
  if (!isRecord(input) || Object.keys(input).some(k => !allowed.includes(k)) ||
      (input.ready !== undefined && typeof input.ready !== 'boolean')) {
    throw new TypeError('Invalid naming input');
  }
  if (input.ready === false) return { title: null, reason: 'not_ready' };
  if (!isRecord(settings) || !isRecord(projects) || typeof cwd !== 'string') {
    throw new TypeError('Invalid naming configuration');
  }
  const topic = field(input.topic ?? '');
  const explicit = field(input.project ?? '');
  const category = field(input.category ?? '');
  if (automatic && (explicit === '项目简称' || category === '主题分类' || topic === '任务主题')) {
    return { title: null, reason: 'placeholder' };
  }
  if (category && !/^[\p{Script=Han}A-Za-z][\p{Script=Han}A-Za-z0-9]{1,7}$/u.test(category)) {
    throw new TypeError('Invalid category');
  }
  if (automatic && evidence === 'conflict') return { title: null, reason: 'project_conflict' };
  const project = projectName(explicit, cwd, projects, { automatic, evidence, category });
  if (!topic) return { title: null, reason: 'missing_topic' };
  if (!project) return { title: null, reason: 'missing_project' };
  const title = project + ' | ' + topic;
  const warnings = [];
  for (const [key, value] of Object.entries({ project, topic, title })) {
    const limit = settings[key + 'SoftLimit'];
    if (!Number.isSafeInteger(limit) || limit < 1) throw new TypeError('Invalid title width limit');
    if (units(value) > limit) warnings.push(key + '_long');
  }
  return { title, project, topic, warnings };
}
