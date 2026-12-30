// What a new server runs once, as its post-install script: it fetches this same version of AHI from its public release,
// checks it, and puts it behind the server's own name with a real certificate. The script is kept in the owner's
// Hostinger account until it is deleted, so it holds no secret: only the fingerprint of the one that may claim the server.
const {quoteSh}=require('./system.cjs');
const HOST=/^srv\d{1,12}\.hstgr\.cloud$/;
const AGENT_PORT=4189,AHI_PORT=18789;
function caddyfile(host){return `${host} {
	encode gzip
	handle /ahi-setup/* {
		reverse_proxy 127.0.0.1:${AGENT_PORT} {
			header_up CF-Connecting-IP {remote_host}
		}
	}
	handle {
		reverse_proxy 127.0.0.1:${AHI_PORT} {
			header_up CF-Connecting-IP {remote_host}
		}
	}
	handle_errors {
		header Content-Type "text/html; charset=utf-8"
		header Retry-After 5
		respond "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><meta http-equiv=refresh content=5><title>AHI</title><p style='font:18px system-ui;margin:20vh auto;max-width:20em;text-align:center'>AHI is starting. This page opens by itself.</p>" 503
	}
}
`;}
const unit=()=>`[Unit]
Description=AHI
After=network-online.target
Wants=network-online.target

[Service]
User=ahi
WorkingDirectory=/home/ahi
Environment=HOME=/home/ahi AHI_HOST_FILE=/etc/ahi/host AHI_CLAIM_FILE=/etc/ahi/claim
ExecStart=/opt/ahi/current/resources/runtime/node /opt/ahi/current/resources/setup-server/src/server-agent-runner.cjs
Restart=always
RestartSec=5
KillMode=mixed
TimeoutStopSec=60
NoNewPrivileges=yes
ProtectSystem=full

[Install]
WantedBy=multi-user.target
`;
/** Runs a script of ours until it has worked once, with a restart of the server in between or not. */
const once=(what,file,every)=>`[Unit]
Description=${what}
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/bash ${file}
Restart=on-failure
RestartSec=${every}

[Install]
WantedBy=multi-user.target
`;
// What the browser's room (app/scripts/browser-jail.py) and Google's own build of Chrome need on a plain Ubuntu 24.04.
// Ubuntu's own policy stays as it is, and so does NoNewPrivileges above. The browser itself is fetched and tried by AHI (app/src/browser/live.ts), not here.
const BROWSER=['dbus-user-session','python3','libnss3','libasound2t64','libatk-bridge2.0-0t64','libatk1.0-0t64','libatspi2.0-0t64','libcap2','libdbus-1-3','libdrm2','libexpat1','libgbm1','libglib2.0-0t64','libx11-6','libxcb1','libxcomposite1','libxdamage1','libxext6','libxfixes3','libxkbcommon0','libxrandr2'];
const HEAD=`#!/bin/bash
set -Eeuo pipefail
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1 HOME=/root
again(){ local n; for n in 1 2 3 4 5; do "$@" && return 0; sleep $((n*5)); done; return 1; }
packages(){ again apt-get -o DPkg::Lock::Timeout=300 "$@"; }
`;
/** app = {url,sha256,version}: the Linux app of this release. claim = sha256 of the secret, in hex. */
function serverScript({host,app,claim}){
  if(!HOST.test(host))throw Error('host');
  if(!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\/[\w.+-]+\/[\w.+-]+\.AppImage$/.test(app.url))throw Error('url');
  if(!/^[0-9a-f]{64}$/.test(app.sha256)||!/^[0-9a-f]{64}$/.test(claim)||!/^\d+\.\d+\.\d+$/.test(app.version))throw Error('digest');
  const file=(path,text,end='AHI_FILE')=>`cat > ${path} <<'${end}'\n${text}${end}`,there=quoteSh('/opt/ahi/'+app.version);
  const setup=`${HEAD}# AHI: sets up this new server. It stops at once if that is done; what was left half done, it does again.
[ -e /opt/ahi/done ] && { echo "AHI is already on this server: nothing was changed."; exit 0; }
trap 'echo "AHI setup stopped at line $LINENO. It is tried again in a minute."' ERR
packages update -q
packages install -yq caddy ufw curl ca-certificates git python3
ufw allow 22/tcp; ufw allow 80/tcp; ufw allow 443/tcp; ufw allow 443/udp; ufw --force enable
id ahi >/dev/null 2>&1 || useradd --create-home --shell /bin/bash ahi
chmod 700 /home/ahi
# One try leaves nothing behind for the next, however it ends: a server that tries every minute would fill its disk.
rm -rf /opt/ahi/new.??????
work=$(mktemp -d /opt/ahi/new.XXXXXX)
trap 'rm -rf "$work"' EXIT
again curl -fsSL --proto '=https' --proto-redir '=https' --max-time 1200 -o "$work/ahi.AppImage" ${quoteSh(app.url)}
echo ${quoteSh(app.sha256+'  ')}"$work/ahi.AppImage" | sha256sum --check --status || { echo "The download is not the released AHI: nothing was started."; exit 1; }
chmod 755 "$work/ahi.AppImage"
(cd "$work" && ./ahi.AppImage --appimage-extract >/dev/null)
chmod -R a+rX,go-w "$work/squashfs-root"
[ -e ${there} ] || mv "$work/squashfs-root" ${there}
ln -sfn ${there} /opt/ahi/current
chown root:ahi /etc/ahi/claim; chmod 640 /etc/ahi/claim
# The browser runs under limits that the user's own session holds, so that session starts with the server.
uid=$(id -u ahi)
mkdir -p /etc/systemd/system/ahi.service.d
cat > /etc/systemd/system/ahi.service.d/browser.conf <<AHI_FILE
[Unit]
Wants=user@$uid.service
After=user@$uid.service
[Service]
Environment=APP_BROWSER_SETUP=/opt/ahi/browser-parts XDG_RUNTIME_DIR=/run/user/$uid DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$uid/bus
AHI_FILE
loginctl enable-linger ahi || echo "The browser cannot run here: a user of this server gets no session of their own."
${file('/etc/systemd/system/ahi.service',unit())}
${file('/etc/caddy/Caddyfile',caddyfile(host))}
systemctl daemon-reload
systemctl enable --now ahi.service
systemctl enable caddy; systemctl restart caddy
touch /opt/ahi/done
systemctl enable --now --no-block ahi-browser.service
echo "AHI is on this server."
`;
  const parts=`${HEAD}# What AHI's browser needs from the system. Until this has worked, all the rest of AHI works without it.
packages update -q
packages install -yq --no-install-recommends ${BROWSER.join(' ')}
touch /opt/ahi/browser-parts
`;
  // Hostinger runs this once. It only puts the work in place; the server itself does it, and does it again if it failed.
  return `#!/bin/bash
# AHI: sets up this new server. How it goes: journalctl -u ahi-setup
set -Eeuo pipefail
[ -e /etc/ahi/host ] && { echo "AHI is already on this server: nothing was changed."; exit 0; }
install -d -m 755 /opt/ahi /etc/ahi
printf '%s\\n' ${quoteSh(claim)} > /etc/ahi/claim
chmod 600 /etc/ahi/claim
${file('/opt/ahi/setup.sh',setup,'AHI_SETUP')}
${file('/opt/ahi/browser.sh',parts,'AHI_SETUP')}
chmod 700 /opt/ahi/setup.sh /opt/ahi/browser.sh
${file('/etc/systemd/system/ahi-setup.service',once('Sets up AHI','/opt/ahi/setup.sh',60))}
${file('/etc/systemd/system/ahi-browser.service',once('What the browser of AHI needs','/opt/ahi/browser.sh',600))}
printf '%s\\n' ${quoteSh(host)} > /etc/ahi/host
systemctl daemon-reload
systemctl enable --now --no-block ahi-setup.service
echo "AHI is setting up this server."
`;
}
module.exports={serverScript,caddyfile,unit,BROWSER,HOST,AGENT_PORT,AHI_PORT};
