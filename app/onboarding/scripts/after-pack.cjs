/** The build stops when the server inside the app would look for a file that did not come along, or hold to talk for its key program. */
const fs = require('node:fs');
const path = require('node:path');
const { NAME: HOLD_KEY } = require('./build-hold-key.cjs');

/** Named, and right to be missing: what each home makes for itself, and what works without (the server looks first). */
const OPTIONAL = new Set(['config/users.json', 'config/categories.json', 'scripts/ship/ship.sh']);
const files = (dir, out = []) => { for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) e.isDirectory() ? files(path.join(dir, e.name), out) : out.push(path.join(dir, e.name)); return out; };

/** Every file of its own that this server names in its code: "scripts/x.py", "../../hooks/y.mjs", agentScript("z.mjs"), a script beside a script. */
function named(server) {
  const out = new Map();
  for (const file of [...files(path.join(server, 'dist')), ...files(path.join(server, 'scripts')), ...files(path.join(server, 'hooks'))].filter((f) => /\.[cm]?js$/.test(f))) {
    const text = fs.readFileSync(file, 'utf8'), add = (rel) => OPTIONAL.has(rel) || out.set(rel, path.relative(server, file));
    for (const m of text.matchAll(/["'](?:\.\.?\/)*((?:scripts|hooks|config)\/[\w./-]+\.(?:[cm]?js|py|json|sh))["']/g)) add(m[1]);
    for (const m of text.matchAll(/agentScript\(["']([\w.-]+)["']\)/g)) add(`scripts/${m[1]}`);
    const own = path.relative(server, path.dirname(file));
    if (own !== 'dist' && !own.startsWith('dist' + path.sep)) for (const m of text.matchAll(/["']\.\/([\w.-]+\.(?:[cm]?js|py|json))["']/g)) add(path.join(own, m[1]).split(path.sep).join('/'));
  }
  return out;
}
/** [what is missing, who asks for it] */
const missing = (server) => [...named(server)].filter(([rel]) => !fs.existsSync(path.join(server, rel)));

module.exports = async (context) => {
  const resources = context.packager.getResourcesDir(context.appOutDir), server = path.join(resources, 'ahi-server'), gone = missing(server), key = HOLD_KEY[context.electronPlatformName];
  if (key && !fs.existsSync(path.join(resources, 'runtime', key))) throw Error(`${key} is not in the app: npm run stage:runtime builds it on the system it is for.`);
  if (!fs.existsSync(path.join(server, 'dist', 'index.js'))) throw Error('The server is not in the app.');
  if (gone.length) throw Error(`The server in the app needs files that were left out:\n${gone.map(([f, by]) => `  ${f} (named in ${by})`).join('\n')}`);
  console.log(`every file the server names is in the app (${named(server).size})`);
};
Object.assign(module.exports, { named, missing });
