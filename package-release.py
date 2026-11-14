"""Build the complete portable source/UI distribution; never package local state."""
from pathlib import Path
import hashlib, io, json, tarfile, zipfile
root = Path(__file__).resolve().parent
version = json.loads((root / 'package.json').read_text(encoding='utf8'))['version']
release = version + '-r4'
out = root / 'dist'
out.mkdir(exist_ok=True)
required = [
    'package.json', 'server.mjs', 'store.mjs', 'backend.mjs', 'official-core.mjs',
    'official-panel-proxy.mjs', 'auto-wiki.mjs', 'auto-wiki-transport.mjs', 'auto-wiki-runtime.mjs', 'auto-wiki-scheduler.mjs',
    'auto-wiki.test.mjs', 'auto-wiki-transport.test.mjs', 'auto-wiki-runtime.test.mjs', 'auto-wiki-scheduler.test.mjs', 'backend.test.mjs', 'server.test.mjs',
    'official-core.test.mjs', 'official-panel-proxy.test.mjs', 'prepare-connector.mjs',
    'start-linux.sh', 'start-windows.ps1', 'Start Memory Desk.cmd', 'Dockerfile',
    '.dockerignore', '.gitignore', 'README.md', 'V2-CONTRACT.md', 'FEATURES.md',
    'package-release.py', 'verify-release.py', 'verification/smoke-release.mjs',
]
contents = {name: (root / name).read_bytes() for name in required}
def add_tree(relative):
    directory = root / relative
    for path in sorted(directory.rglob('*')):
        if path.is_file() and not any(p in {'node_modules', '.git', 'data'} for p in path.relative_to(directory).parts):
            contents[path.relative_to(root).as_posix()] = path.read_bytes()
add_tree('lib')
# The full official UI, source, lockfile and license remain available for review/build.
for part in ['src', 'public', 'dist', 'tests']:
    add_tree('official-panel/' + part)
for path in (root / 'official-panel').iterdir():
    if path.is_file() and (path.suffix in {'.json', '.html', '.js', '.ts', '.cjs', '.md'} or path.name == 'THIRD-PARTY-LICENSE') and not path.name.startswith('.env'):
        contents[path.relative_to(root).as_posix()] = path.read_bytes()
for folder, files in {
    'full-connector': ['package.json', 'full-host-v2.0.2.mjs', 'index.mjs', 'engine.mjs',
        'full-sync.mjs', 'full-runtime.mjs', 'full-sync.test.mjs', 'full-runtime.test.mjs',
        'full-connector.test.mjs', 'README.md', 'icon.svg', 'locale/en.json', 'locale/zh.json'],
    # Read-only legacy migration and regression fixtures; do not enable the old collector.
    'connector': ['package.json', 'index.mjs', 'engine.mjs', 'legacy-host-v1.3.0.mjs',
        'team-host-v1.3.0.mjs', 'engine.test.mjs', 'connector.test.mjs', 'README.md',
        'icon.svg', 'locale/en.json', 'locale/zh.json'],
}.items():
    for name in files:
        key = folder + '/' + name
        contents[key] = (root / key).read_bytes()
# Destination pairing generates absolute, platform-correct paths. Local ones must not ship.
contents['full-connector/cordis.patch.yml'] = json.dumps([{'insert': [{
    'id': 'dsh-project-memory-full', 'name': './full-host-v2.0.2.mjs',
    'config': {'settingsFile': './data/connector.json'},
}]}], indent=2).encode() + b'\n'
contents['connector/cordis.patch.yml'] = b'[]\n'
manifest = {
    'version': version, 'release': release, 'node': '>=24', 'officialCommit': '42d4cde50c5a83182fced8c584f9ddb32a620615',
    'files': {name: hashlib.sha256(data).hexdigest() for name, data in sorted(contents.items())},
    'excluded': ['data', 'credentials', 'bridge token', 'profile', 'databases', 'node runtime', 'node_modules'],
    'note': 'Portable app and full connector; Node24 and the official Tencent services are installed separately. Run prepare-connector.mjs on the destination before installing full-connector.',
}
contents['SHA256SUMS.json'] = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode('utf8')
archives = [out / f'memory-desk-{release}-windows-linux.zip', out / f'memory-desk-{release}-linux.tar.gz']
for path in archives:
    if path.exists():
        raise SystemExit('Release archive already exists; choose a new version instead of overwriting history.')
with zipfile.ZipFile(archives[0], 'w', compression=zipfile.ZIP_DEFLATED) as archive:
    for name, data in sorted(contents.items()):
        archive.writestr('memory-desk/' + name, data)
with tarfile.open(archives[1], 'w:gz') as archive:
    for name, data in sorted(contents.items()):
        info = tarfile.TarInfo('memory-desk/' + name)
        info.size = len(data)
        info.mode = 0o755 if name.endswith('.sh') else 0o644
        info.uid = info.gid = info.mtime = 0
        archive.addfile(info, io.BytesIO(data))
summary = {'version': version, 'archives': [{'name': p.name, 'bytes': p.stat().st_size,
    'sha256': hashlib.sha256(p.read_bytes()).hexdigest()} for p in archives],
    'files': len(contents), 'containsLocalData': False}
(root / 'verification' / f'release-{release}.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
print(json.dumps(summary, ensure_ascii=False))
