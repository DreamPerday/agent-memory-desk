"""Read-only upstream comparison; writes evidence only within this official-panel fork."""
import hashlib
import json
import pathlib
import tarfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
SOURCE = ROOT.parent.parent / 'tdbam' / 'MemoryPanel' / 'web'
ARCHIVE = ROOT.parent.parent / 'tdbam-feat-server_team.tar.gz'

def sha(data):
    return hashlib.sha256(data).hexdigest()

manifest = json.loads((ROOT / 'UPSTREAM-FILES.json').read_text(encoding='utf-8-sig'))
rows = []
for entry in manifest:
    path = entry['path']
    current = SOURCE.joinpath(path).read_bytes()
    fork = ROOT.joinpath(path)
    fork_sha = sha(fork.read_bytes()) if fork.exists() else None
    rows.append({**entry, 'sourceStillMatchesCopiedSnapshot': sha(current) == entry['sha256'],
                 'forkSha256': fork_sha, 'changed': fork_sha != entry['sha256']})
canonical = ''.join(f"{row['path']}\0{row['sha256']}\n" for row in manifest).encode('utf8')
archive_commit = None
archive_matches = []
archive_missing = []
if ARCHIVE.exists():
    with tarfile.open(ARCHIVE, 'r:gz') as tar:
        first = tar.next()
        archive_commit = tar.pax_headers.get('comment')
        targets = {row['path']: row['sha256'] for row in manifest}
        for member in tar:
            marker = '/MemoryPanel/web/'
            if not member.isfile() or marker not in member.name:
                continue
            relative = member.name.split(marker, 1)[1]
            if relative in targets:
                archive_matches.append({'path': relative, 'matches': sha(tar.extractfile(member).read()) == targets.pop(relative)})
        archive_missing = list(targets)
report = {
    'sourceDirectory': str(SOURCE), 'archive': str(ARCHIVE),
    'archivePaxCommit': archive_commit,
    'archiveFullyMatchesCopiedSource': bool(archive_matches) and not archive_missing and all(row['matches'] for row in archive_matches),
    'archiveComparedFiles': len(archive_matches), 'archiveMissingFiles': archive_missing,
    'archiveMismatches': [row['path'] for row in archive_matches if not row['matches']],
    'sourceFileCount': len(rows), 'sourceTreeSha256': sha(canonical),
    'manifestSha256': sha((ROOT / 'UPSTREAM-FILES.json').read_bytes()),
    'sourceStillMatchesCopiedSnapshot': all(row['sourceStillMatchesCopiedSnapshot'] for row in rows),
    'missingForkFiles': [row['path'] for row in rows if row['forkSha256'] is None],
    'unchangedFileCount': sum(not row['changed'] for row in rows),
    'changedFiles': [row for row in rows if row['changed']],
    'upstreamLicenseSha256': sha((SOURCE.parents[1] / 'LICENSE').read_bytes()),
    'forkLicenseSha256': sha((ROOT / 'THIRD-PARTY-LICENSE').read_bytes()),
}
output = ROOT / 'FORK-VERIFICATION.json'
output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
print(json.dumps(report, ensure_ascii=False, indent=2))
