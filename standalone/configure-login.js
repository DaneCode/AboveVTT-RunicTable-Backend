// Run as root in an interactive terminal. Keep client secrets out of shell history.
const fs = require('node:fs')
const {execFileSync} = require('node:child_process')
const path = '/etc/abovevtt/runictable.env'
const config = new Map()
if (fs.existsSync(path)) {
  for(const line of fs.readFileSync(path,'utf8').split('\n').filter(Boolean)){
    if(!/^[A-Z_]+=[a-zA-Z0-9_.,:=-]+$/.test(line)) throw Error('Nonstandard configuration. Edit the environment file directly.')
    const at=line.indexOf('=')
    config.set(line.slice(0,at),line.slice(at+1))
  }
}
const [, ,command,arg,workspace='home']=process.argv
if(command==='list'){
  const sqlite=require('sqlite3')
  const db=new sqlite.Database('/var/lib/abovevtt/data.sqlite',sqlite.OPEN_READONLY)
  const bans=new Set((config.get('BANNED_ACCOUNTS') || '').split(',').filter(Boolean))
  db.all('SELECT subject,nickname,last_login FROM accounts ORDER BY last_login DESC',(error,rows)=>{
    if(error) throw error
    for(const row of rows) console.log(JSON.stringify({...row,banned:bans.delete(row.subject)}))
    for(const subject of bans) console.log(JSON.stringify({subject,banned:true}))
  })
  db.close()
  return
}
if(command==='ban' || command==='unban'){
  if(!/^(google|discord):[A-Za-z0-9_-]{1,128}$/.test(arg || '')) throw Error('Expected provider:subject')
  const bans=new Set((config.get('BANNED_ACCOUNTS') || '').split(',').filter(Boolean))
  if(command==='ban') bans.add(arg)
  else bans.delete(arg)
  if(bans.size) config.set('BANNED_ACCOUNTS',[...bans].join(','))
  else config.delete('BANNED_ACCOUNTS')
} else if(command==='approve' || command==='map' || command==='remove'){
  if(!/^(google|discord):[A-Za-z0-9_-]{1,128}$/.test(arg || '') ||
     !/^[A-Za-z0-9_-]{1,128}$/.test(workspace)) throw Error('Expected provider:subject and workspace')
  const accounts=(config.get('DM_ACCOUNTS') || '').split(',').filter(x=>x && !x.startsWith(arg+'='))
  if(command!=='remove') accounts.push(arg+'='+workspace)
  if(accounts.length) config.set('DM_ACCOUNTS',accounts.join(','))
  else config.delete('DM_ACCOUNTS')
} else if(command==='google' || command==='discord'){
  if (!process.stdin.isTTY) throw Error('Interactive terminal required')
  for (const field of ['CLIENT_ID','CLIENT_SECRET']){
    const value=execFileSync('systemd-ask-password',['--timeout=180',command+' '+field],{encoding:'utf8',stdio:['inherit','pipe','inherit']}).trim()
    if(!/^[a-zA-Z0-9_.-]+$/.test(value)) throw Error('Invalid credential format')
    config.set(command.toUpperCase()+'_'+field,value)
  }
} else {
  console.error('Usage: node configure-login.js google | discord | list | map provider:subject [workspace] | remove provider:subject | ban provider:subject | unban provider:subject')
  process.exit(1)
}
const temp=path+'.'+process.pid
fs.writeFileSync(temp,Array.from(config,([k,v])=>k+'='+v+'\n').join(''),{mode:0o600,flag:'wx'})
fs.renameSync(temp,path)
console.log('Saved. Run systemctl restart abovevtt to apply changes. This disconnects active sockets.')
