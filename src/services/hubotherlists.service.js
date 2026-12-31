const fs = require('fs').promises;
const path = require('path');
const { spawn } = require('child_process');

const ROOT = '/var/mos/hub';
const INDEX = `${ROOT}/other_lists.json`;

const limits = {
  ms: 60000,
  cloneBytes: 50 * 1024 * 1024,
  files: 2000,
  fileBytes: 1024 * 1024,
  lists: 100,
  protocols: 'https'
};

let running = null;
let again = false;
let asked = new Set();

class OverLimit extends Error {}

const lstat = (file) => fs.lstat(file).catch(() => null);

const subdirs = async (dir) => ((await lstat(dir))?.isDirectory() ? fs.readdir(dir) : []);

const checkSize = async (dir) => {
  let bytes = 0;
  let files = 0;
  const walk = async (folder) => {
    for (const e of await fs.readdir(folder, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(folder, e.name);
      if (e.isDirectory()) {
        await walk(file);
        continue;
      }
      bytes += (await lstat(file))?.size || 0;
      if (!folder.startsWith(path.join(dir, '.git'))) files += 1;
      if (bytes > limits.cloneBytes) throw new OverLimit(`larger than ${limits.cloneBytes} bytes`);
      if (files > limits.files) throw new OverLimit(`more than ${limits.files} files`);
    }
  };
  await walk(dir);
};

const shortReason = (stderr) => (stderr.trim().split('\n').pop() || 'git failed').replace(/\/\/[^/@\s]*@/g, '//').slice(0, 200);

const git = (args, { deadline, dir }) => new Promise((resolve, reject) => {
  const child = spawn('git', args, {
    detached: true,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', GIT_ALLOW_PROTOCOL: limits.protocols }
  });
  let stderr = '';
  let failure = null;
  let ended = false;
  const stop = (error) => {
    failure = failure || error;
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {}
  };
  child.stderr.on('data', data => { stderr = (stderr + data).slice(-2000); });
  const timer = setTimeout(() => stop(new Error(`no complete answer within ${limits.ms / 1000} s`)), Math.max(deadline - Date.now(), 1));
  const watch = async () => {
    while (!ended) {
      await checkSize(dir).catch(stop);
      await new Promise(done => setTimeout(done, 100));
    }
  };
  watch();
  child.on('error', error => { failure = failure || error; });
  child.on('close', code => {
    ended = true;
    clearTimeout(timer);
    if (failure) reject(failure);
    else if (code === 0) resolve();
    else reject(new Error(shortReason(stderr)));
  });
});

const readSmall = async (hub, file) => {
  const stat = await lstat(file);
  if (!stat?.isFile()) return null;
  if (stat.size > limits.fileBytes) {
    console.warn(`Hub: ${path.basename(file)} of a list that is not switched on is larger than ${limits.fileBytes} bytes, skipping`);
    return null;
  }
  return hub._readJsonFile(file);
};

const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const link = (value) => (typeof value === 'string' && value.length <= 2000 && /^https?:\/\//i.test(value) ? value : '');
const words = (value) => [].concat(value || []).filter(v => typeof v === 'string').slice(0, 20).map(v => v.slice(0, 50));

const readLists = async () => {
  try {
    return JSON.parse(await fs.readFile(INDEX, 'utf8'));
  } catch {
    return {};
  }
};

const offLists = async (hub) => {
  const on = new Set((await hub.getRepositories()).map(url => hub._normalizeRepoUrl(url)));
  return (await hub.getKnownRepositories()).filter(url => /^https:\/\/[^/@\s]+\//i.test(url) && !on.has(hub._normalizeRepoUrl(url)));
};

const readList = async (hub, url) => {
  const dir = await fs.mkdtemp(`${ROOT}/other-`);
  try {
    const limit = { deadline: Date.now() + limits.ms, dir };
    const safe = ['-c', 'credential.helper=', '-c', 'core.askPass=', '-c', 'core.symlinks=false', '-c', 'http.followRedirects=false'];
    await git([...safe, 'clone', '-q', '--depth=1', '--filter=blob:none', '--sparse', '--', url, dir], limit);
    await git([...safe, '-C', dir, 'sparse-checkout', 'set', 'docker', 'compose', 'plugins'], limit);
    await checkSize(dir);
    const maintainer = hub._validateMaintainerInfo(await readSmall(hub, path.join(dir, 'maintainer.json')), dir);
    const entries = [];
    const add = async (type, file, name) => {
      const t = await readSmall(hub, file);
      if (!t || !hub._isTemplateIndexable(t, name, dir)) return;
      const entry = {
        name: text(t.name, 200),
        maintainer: text(maintainer.maintainer || (type === 'plugin' && t.author), 200),
        maintainer_donate: link(maintainer.donation),
        donate: link(t.donate),
        support: link(t.support),
        type,
        category: words(t.category),
        description: text(t.description, 10000),
        readme_url: link(t.readme_url),
        website: link({ docker: t.project, compose: t.website, plugin: t.homepage }[type]),
        repository: text(type === 'docker' ? t.repo : t.repository, 500),
        architecture: t.architecture ? words(t.architecture) : null,
        list: url
      };
      entries.push(entry);
    };
    for (const type of ['docker', 'plugin']) {
      const folder = path.join(dir, type === 'plugin' ? 'plugins' : type);
      for (const file of await subdirs(folder)) {
        if (file.endsWith('.json')) await add(type, path.join(folder, file), path.basename(file, '.json'));
      }
    }
    for (const name of await subdirs(path.join(dir, 'compose'))) {
      const folder = path.join(dir, 'compose', name);
      if ((await lstat(folder))?.isDirectory()) await add('compose', path.join(folder, 'template.json'), name);
    }
    return entries;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
};

const fetchAll = async (hub) => {
  await fs.mkdir(ROOT, { recursive: true });
  for (const name of await fs.readdir(ROOT)) {
    if (name.startsWith('other-')) await fs.rm(path.join(ROOT, name), { recursive: true, force: true });
  }
  if (!await lstat(hub.knownReposPath)) {
    await hub.initKnownRepositories();
    while (hub._knownReposFetching) await new Promise(done => setTimeout(done, 100));
  }
  const urls = (await offLists(hub)).slice(0, limits.lists);
  asked = new Set(urls);
  const previous = await readLists();
  const lists = {};
  for (const url of urls) {
    if (previous[url]) lists[url] = previous[url];
  }
  const save = async () => {
    await fs.writeFile(`${INDEX}.tmp`, JSON.stringify(lists));
    await fs.rename(`${INDEX}.tmp`, INDEX);
  };
  await save();
  for (const url of urls) {
    try {
      lists[url] = await readList(hub, url);
    } catch (error) {
      if (error instanceof OverLimit) delete lists[url];
      console.warn(`Hub: skipping ${url}, a list that is not switched on: ${error.message}`);
    }
    await save();
  }
};

const refresh = (hub) => {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      await fetchAll(hub);
    } while (again);
  })()
    .catch(error => console.warn(`Hub: lists that are not switched on: ${error.message}`))
    .finally(() => { running = null; });
  return running;
};

const entries = async (hub, indexed) => {
  const key = t => [
    t.type,
    String(t.name).toLowerCase(),
    t.type === 'docker' ? hub._normalizeImageRef(t.repository) : hub._normalizeRepoUrl(t.repository)
  ].join('\n');
  const have = new Set(indexed.map(key));
  const off = await offLists(hub);
  const unread = !await lstat(INDEX);
  if (!running && (unread || off.slice(0, limits.lists).some(url => !asked.has(url)))) refresh(hub);
  const pending = running !== null;
  const lists = await readLists();
  return {
    pending,
    entries: off
      .flatMap(url => lists[url] || [])
      .filter(t => !have.has(key(t)))
      .sort((a, b) => a.name.localeCompare(b.name))
  };
};

module.exports = { refresh, entries, limits };
