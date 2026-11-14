from pathlib import Path, PurePosixPath
import hashlib, json, tarfile, zipfile
root = Path(__file__).resolve().parent
version = json.loads((root / 'package.json').read_text(encoding='utf8'))['version']
release = version + '-r4'
with zipfile.ZipFile(root / f'dist/memory-desk-{release}-windows-linux.zip') as bundle:
    assert len(bundle.namelist()) == len(set(bundle.namelist()))
    archive = {n[len('memory-desk/'):]: bundle.read(n) for n in bundle.namelist()}
manifest = json.loads(archive.pop('SHA256SUMS.json'))
assert manifest['version'] == version
assert set(manifest['files']) == set(archive)
for name, data in archive.items():
    parts = PurePosixPath(name).parts
    assert not name.startswith(('/', '../', 'data/')) and '..' not in parts
    assert 'node_modules' not in parts and not any(p.startswith('.env') for p in parts)
    assert not name.endswith(('.sqlite', '.db', '.sqlite-wal', '.sqlite-shm'))
    assert hashlib.sha256(data).hexdigest() == manifest['files'][name]
required = ['official-core.mjs', 'official-panel-proxy.mjs', 'auto-wiki.mjs', 'auto-wiki-transport.mjs', 'auto-wiki-runtime.mjs', 'auto-wiki-scheduler.mjs', 'official-panel/dist/index.html',
    'official-panel/THIRD-PARTY-LICENSE', 'full-connector/full-host-v2.0.2.mjs', 'full-connector/full-runtime.mjs']
assert all(path in archive for path in required)
with tarfile.open(root / f'dist/memory-desk-{release}-linux.tar.gz') as bundle:
    members = {m.name[len('memory-desk/'):]: m for m in bundle.getmembers()}
    assert set(members) == set(archive) | {'SHA256SUMS.json'}
    for name, data in archive.items():
        assert members[name].isfile() and bundle.extractfile(members[name]).read() == data
    assert members['start-linux.sh'].mode == 0o755
assert b'D:\\' not in archive['full-connector/cordis.patch.yml']
assert b'./full-host-v2.0.2.mjs' in archive['full-connector/cordis.patch.yml']
print(json.dumps({'verified': True, 'version': version, 'files': len(archive) + 1,
    'allSHA256Match': True, 'zipTarContentsIdentical': True, 'fullOfficialUIIncluded': True,
    'fullConnectorIncluded': True, 'linuxLauncherExecutable': True, 'localDataIncluded': False}))
