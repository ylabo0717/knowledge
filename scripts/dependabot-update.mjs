import { readFileSync } from 'node:fs';

const {
  GITHUB_ACTOR,
  GITHUB_ACTOR_ID,
  GITHUB_TRIGGERING_ACTOR,
  GITHUB_EVENT_PATH,
  REPO,
  HEAD_SHA,
  BASE_SHA,
} = process.env;

function dependabot(user) {
  return user?.id === 49699333 && user.login === 'dependabot[bot]';
}

// .github/dependabot.yml の更新先に合わせる。版の前後は同じまま、依存の名前は署名済みの更新対象と一致させる。
const updates = [
  [
    /^(?:(?:apps|packages)\/[\w-]+\/)?package\.json$/,
    'npm',
    /^( {4}"([@\w./-]+)": "[~^]?)\d+\.\d+\.\d+[\w.-]*(",?)$/,
  ],
  [/^pnpm-workspace\.yaml$/, 'npm', /^( {2}"?([@\w./-]+)"?: )\d+\.\d+\.\d+[\w.-]*$/],
  [/^pnpm-lock\.yaml$/, 'npm'],
  [
    /^\.github\/(?:workflows\/[\w-]+|actions\/[\w-]+\/action)\.ya?ml$/,
    'github-actions',
    /^( +(?:- )?uses: (?:docker:\/\/)?([\w.-]+\/[\w.-]+)(?:\/[\w.-]+)*@)(?:[a-f0-9]{40}|sha256:[a-f0-9]{64})(?: # v?\d[\w.-]*)?$/,
  ],
  [
    /^(?:deploy|docker\/postgres)\/Dockerfile$/,
    'docker',
    /^(FROM ([\w./-]+):)[\w.-]+@sha256:[a-f0-9]{64}( AS [\w-]+)?$/,
  ],
  [
    /^(?:docker-compose\.yml|deploy\/(?:monitoring\/)?compose\.yaml)$/,
    'docker-compose',
    /^( +image: ([\w./-]+):)[\w.-]+@sha256:[a-f0-9]{64}$/,
  ],
];

// peer の版が変わると、利用側の版が同じでも行が変わる。署名された更新の旧版を新版に
// 置き換えた結果と行全体が一致したときだけ、変更のない行として扱う。
function matchPeerUpdates(lines, names) {
  const oldVersions = new Set();
  const newVersions = new Map();
  for (const line of lines) {
    const [, sign, name, version] =
      line.match(/^([-+]) {2}'?([@\w./-]+)@(\d+\.\d+\.\d+[\w.-]*)'?:$/) ?? [];
    if (!names.has(name)) continue;
    if (sign === '-') oldVersions.add(`${name}@${version}`);
    else newVersions.set(name, version);
  }

  const removed = [];
  for (const [i, line] of lines.entries()) {
    if (line[0] === '-') removed.push(i);
    else if (line[0] !== '+') removed.length = 0;
    else {
      const index = removed.shift();
      const prefix = line.match(
        /^\+((?: {2}'?[@\w./-]+@| {6}'?[@\w./-]+'?: | {8}version: )\d[\w.-]*\()/,
      )?.[1];
      if (index === undefined || !prefix) continue;
      const before = lines[index].slice(1);
      if (!before.startsWith(prefix)) continue;
      const updated = before.replace(/\(([@\w./-]+)@([\w.-]+)(?=[()])/g, (text, name, version) =>
        oldVersions.has(`${name}@${version}`) && newVersions.has(name)
          ? `(${name}@${newVersions.get(name)}`
          : text,
      );
      if (updated !== line.slice(1)) return false;
      lines[index] = ` ${before}`;
      lines[i] = ` ${updated}`;
    }
  }
  return true;
}

// 追加と削除を別々にたどる。更新対象が使う間接依存だけ、パッケージの版とその下の情報も変更できる。
function lockfileSide(lines, names, sign) {
  const packages = new Map();
  const related = new Set();
  let children;
  let dependency;
  for (const raw of lines) {
    const marker = raw[0];
    if (marker !== sign && (marker === '-' || marker === '+')) continue;
    const line = raw.slice(1);
    if (!line.startsWith('    ')) {
      children = undefined;
      dependency = undefined;
    }
    if (marker !== sign) {
      const key = line.match(/^ {4}(?: {2})?'?([@\w./-]+)'?:$/);
      if (key) dependency = key[1];
      continue;
    }
    if (!line) continue;
    // 廃止の案内には移行先の URL が含まれることがある。
    if (children && /^ {4}deprecated: /.test(line)) continue;
    if (line.includes('://') || /\b(?:file|link|tarball|git):/.test(line)) return false;
    const entry = line.match(/^ {2}'?([@\w./-]+)@(\d+\.\d+\.\d+[\w.-]*)/);
    if (entry) {
      const id = `${entry[1]}@${entry[2]}`;
      children = packages.get(id) ?? new Set();
      packages.set(id, children);
      if (names.has(entry[1])) related.add(id);
      continue;
    }
    // catalogs と importers は直前のキー、overrides は行内の名前で照合する。
    if (/^ {6}(?: {2})?(?:specifier|version): [~^]?\d/.test(line)) {
      if (!names.has(dependency)) return false;
      continue;
    }
    const reference = line.match(/^ {2}(?: {4})?'?([@\w./-]+)'?: (\d+\.\d+\.\d+[\w.-]*)/);
    if (reference) {
      if (children) children.add(`${reference[1]}@${reference[2]}`);
      else if (!names.has(reference[1])) return false;
      continue;
    }
    if (!children) return false;
    if (/^ {4}resolution: \{integrity: sha\d+-[a-zA-Z0-9+/=]+\}$/.test(line)) continue;
    if (
      !/^ {4}(?: {2}|(?:cpu|os|libc|engines|hasBin|optional|dependencies|bundledDependencies|optionalDependencies|peerDependencies|peerDependenciesMeta|transitivePeerDependencies):)/.test(
        line,
      )
    )
      return false;
  }
  if (sign === '+' && !related.size) return false;
  for (const id of related) for (const child of packages.get(id) ?? []) related.add(child);
  return [...packages.keys()].every((id) => related.has(id));
}

function onlyVersions({ status, patch, additions, deletions }, pattern, names) {
  if (status !== 'modified' || !patch || !additions || !deletions) return false;
  const lines = patch.split('\n');
  if (
    lines.filter((line) => line.startsWith('+')).length !== additions ||
    lines.filter((line) => line.startsWith('-')).length !== deletions
  )
    return false;
  if (!pattern) {
    return (
      matchPeerUpdates(lines, names) &&
      lockfileSide(lines, names, '-') &&
      lockfileSide(lines, names, '+')
    );
  }

  const removed = [];
  for (const line of lines) {
    if (!/^[-+]/.test(line)) {
      if (removed.length) return false;
      continue;
    }
    const [, prefix, name, suffix = ''] = line.slice(1).match(pattern) ?? [];
    if (!names.has(name)) return false;
    if (line[0] === '-') removed.push(prefix + suffix);
    else if (removed.shift() !== prefix + suffix) return false;
  }
  return removed.length === 0;
}

function isUpdate(pr, { commits, total_commits, files }) {
  if (
    !dependabot(pr.user) ||
    !dependabot({ id: Number(GITHUB_ACTOR_ID), login: GITHUB_ACTOR }) ||
    GITHUB_TRIGGERING_ACTOR !== GITHUB_ACTOR ||
    pr.head.repo.full_name !== REPO ||
    pr.base.sha !== BASE_SHA ||
    pr.head.sha !== HEAD_SHA
  )
    return false;
  // compare は件数が多いと一部しか返さない。追加されたコミットも一つずつ確かめる。
  if (
    !commits.length ||
    commits.length !== total_commits ||
    commits.length !== pr.commits ||
    commits.at(-1).sha !== HEAD_SHA ||
    !files.length ||
    files.length !== pr.changed_files
  )
    return false;

  const names = new Set();
  for (const { author, committer, commit } of commits) {
    if (
      !dependabot(author) ||
      committer?.id !== 19864447 ||
      committer.login !== 'web-flow' ||
      commit.verification.verified !== true
    )
      return false;
    const [, ...sections] = commit.message.split('\n---\nupdated-dependencies:\n');
    const metadata = sections.at(-1)?.split('\n...')[0];
    if (!metadata) return false;
    const dependencies = [...metadata.matchAll(/^- dependency-name: ["']?([@\w./-]+)["']?$/gm)];
    if (!dependencies.length) return false;
    for (const [, name] of dependencies) names.add(name);
  }
  let ecosystem;
  for (const file of files) {
    const [, type, pattern] = updates.find(([path]) => path.test(file.filename)) ?? [];
    if (!type || (ecosystem && ecosystem !== type)) return false;
    ecosystem = type;
    if (!onlyVersions(file, pattern, names)) return false;
  }
  return true;
}

try {
  const event = JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8'));
  if (!isUpdate(event.pull_request, JSON.parse(readFileSync(0, 'utf8')))) process.exitCode = 1;
} catch {
  console.error('Dependabot の更新を確認できないため、通常のレビューを確認します');
  process.exitCode = 1;
}
