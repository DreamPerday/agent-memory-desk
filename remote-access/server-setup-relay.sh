#!/usr/bin/env bash
# Configure and start the EasyTier relay node as a systemd service.
#
#   NETWORK_NAME=easytier_zy RELAY_IP=10.144.144.10/24 \
#     ssh -i <key> root@<server> 'NETWORK_NAME=... RELAY_IP=... bash /root/server-setup-relay.sh'
#
# The network secret is generated once into /etc/easytier/secret (mode 0600) and is
# printed to stdout only on that first run. Copy it out of band; never commit it.
set -euo pipefail

NETWORK_NAME="${NETWORK_NAME:-easytier_zy}"
RELAY_IP="${RELAY_IP:-10.144.144.10/24}"
SECRET_FILE=/etc/easytier/secret

mkdir -p /etc/easytier
if [ ! -s "$SECRET_FILE" ]; then
  SECRET=$(head -c 24 /dev/urandom | base64 | tr -d '=+/' | cut -c1-28)
  printf 'EASYTIER_SECRET=%s\n' "$SECRET" > "$SECRET_FILE"
  chmod 600 "$SECRET_FILE"
  echo "GENERATED_SECRET=$SECRET"
  echo "Store this now: it grants membership in the overlay."
else
  echo "SECRET_ALREADY_PRESENT (value not printed; delete $SECRET_FILE to rotate)"
fi

cat > /etc/systemd/system/easytier-relay.service <<UNIT
[Unit]
Description=EasyTier relay node for memory-desk remote access
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=/etc/easytier/secret
ExecStart=/usr/local/bin/easytier-core \\
  --network-name ${NETWORK_NAME} \\
  --network-secret \${EASYTIER_SECRET} \\
  --ipv4 ${RELAY_IP} \\
  --listeners tcp://0.0.0.0:11010 \\
  --listeners udp://0.0.0.0:11010 \\
  --rpc-portal 127.0.0.1:15888 \\
  --file-log-level info
Restart=always
RestartSec=5
LimitNOFILE=1048576

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable easytier-relay.service >/dev/null
systemctl restart easytier-relay.service
sleep 3
systemctl is-active easytier-relay.service
echo '--- listening ---'
ss -lntu 2>/dev/null | grep 11010 || true
echo '--- node ---'
/usr/local/bin/easytier-cli -p 127.0.0.1:15888 node 2>&1 | head -12 || true
echo
echo 'REMINDER: allow inbound TCP 11010 and UDP 11010 in the cloud security group.'
echo 'The server firewall may already accept it; the provider console is the usual blocker.'
