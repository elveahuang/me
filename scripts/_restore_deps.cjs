const fs = require('fs');
const { execFileSync } = require('child_process');

const current = JSON.parse(fs.readFileSync('packages/webapp/package.json', 'utf8'));
const head = JSON.parse(execFileSync('git', ['show', 'HEAD:packages/webapp/package.json'], { encoding: 'utf8' }));

let restored = 0;
for (const section of ['dependencies', 'devDependencies']) {
    const target = current[section] || {};
    for (const [name, version] of Object.entries(head[section] || {})) {
        if (!(name in target)) {
            target[name] = version;
            restored += 1;
            console.log('restored', section, name, version);
        }
    }
    current[section] = Object.fromEntries(Object.entries(target).sort(([a], [b]) => a.localeCompare(b)));
}
fs.writeFileSync('packages/webapp/package.json', JSON.stringify(current, null, 4) + '\n', 'utf8');
console.log('total restored', restored);
