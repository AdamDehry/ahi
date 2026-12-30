// Started by the server's own service (server-script.cjs unit), as the user "ahi".
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {startServerAgent}=require('./server-agent.cjs');
const {AGENT_PORT,AHI_PORT}=require('./server-script.cjs');
const line=file=>fs.readFileSync(file,'utf8').trim();
// What AHI's browser asks of this server; the parts themselves come from the system (server-script.cjs).
const browser=Object.fromEntries(['APP_BROWSER_SETUP','XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
const res=path.resolve(__dirname,'../..'),home=os.homedir();
const npm=path.join(res,'app.asar.unpacked/node_modules/npm/bin/npm-cli.js');
startServerAgent({
  dataDir:path.join(home,'.config','ahi-setup'),parent:home,host:line(process.env.AHI_HOST_FILE),claim:line(process.env.AHI_CLAIM_FILE),port:Number(process.env.AHI_SETUP_PORT)||AGENT_PORT,
  service:{vaultHome:home,node:process.execPath,npmCli:fs.existsSync(npm)?npm:undefined,ahi:{serverDir:path.join(res,'ahi-server'),seed:path.join(res,'ahi-seed'),port:Number(process.env.AHI_PORT)||AHI_PORT,env:browser}},
}).then(({agent})=>{const quit=()=>agent.stop().finally(()=>process.exit(0));process.once('SIGTERM',quit);process.once('SIGINT',quit);})
  .catch(e=>{process.stderr.write(`AHI's setup could not start: ${e.message}\n`);process.exit(1);});
