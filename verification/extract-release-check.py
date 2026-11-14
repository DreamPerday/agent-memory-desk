from pathlib import Path
import zipfile, tarfile
root=Path(__file__).resolve().parent.parent
for platform in ['windows','linux']:
    target=root/'verification'/('unpacked-2.0.2-r4-'+platform)
    if target.exists():
        raise SystemExit('Refuse to overwrite a prior clean-unpack check: '+str(target))
    target.mkdir()
    if platform=='windows':
        with zipfile.ZipFile(root/'dist/memory-desk-2.0.2-r4-windows-linux.zip') as archive:
            archive.extractall(target)
    else:
        with tarfile.open(root/'dist/memory-desk-2.0.2-r4-linux.tar.gz') as archive:
            archive.extractall(target,filter='data')
    print(str(target/'memory-desk'))
