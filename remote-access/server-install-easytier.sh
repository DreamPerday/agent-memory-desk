#!/usr/bin/env bash
# Install EasyTier (relay node) on a Linux server that CANNOT reach github.com.
# Pins a fixed release and downloads through a mirror. Verify the archive yourself.
#
#   scp -i <key> server-install-easytier.sh root@<server>:/root/
#   ssh -i <key> root@<server> 'bash /root/server-install-easytier.sh'
set -euo pipefail
TAG="${TAG:-v2.4.5}"
MIRRORS=("https://ghfast.top/" "https://ghproxy.net/")
WORK=/root/easytier
mkdir -p "$WORK"
cd "$WORK"

echo "--- downloading EasyTier $TAG ---"
OK=0
for M in "${MIRRORS[@]}"; do
  URL="${M}https://github.com/EasyTier/EasyTier/releases/download/${TAG}/easytier-linux-x86_64-${TAG}.zip"
  echo "try $URL"
  if curl -fSL -m 180 -o et.zip "$URL" && [ "$(stat -c %s et.zip)" -gt 1000000 ]; then
    OK=1
    echo "downloaded via $M"
    break
  fi
done
[ "$OK" = "1" ] || { echo "all mirrors failed; download manually and place et.zip in $WORK"; exit 1; }
ls -l et.zip

echo "--- unpacking ---"
rm -rf pkg && mkdir -p pkg
if command -v unzip >/dev/null 2>&1; then
  unzip -o -q et.zip -d pkg
else
  python3 - <<'PY'
import zipfile
zipfile.ZipFile('et.zip').extractall('pkg')
PY
fi
find pkg -type f | head -20

echo "--- installing binaries ---"
CORE=$(find pkg -type f -name easytier-core | head -1)
CLI=$(find pkg -type f -name easytier-cli | head -1)
[ -n "$CORE" ] || { echo "easytier-core not found in archive"; exit 1; }
install -m 755 "$CORE" /usr/local/bin/easytier-core
if [ -n "$CLI" ]; then install -m 755 "$CLI" /usr/local/bin/easytier-cli; fi
/usr/local/bin/easytier-core --version
echo "done. next: server-setup-relay.sh"
