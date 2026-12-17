// AboveVTT RunicTable. Provider tokens stay on the server and are discarded
// after looking up the immutable provider subject. Workspace overrides preserve existing campaigns.
const {secret,digest,valid,sessions} = require('./keys')
const {sql} = require('./local')
const providers = {
  discord: {scope:'identify', authorize:'https://discord.com/oauth2/authorize',
    token:'https://discord.com/api/oauth2/token', profile:'https://discord.com/api/v10/users/@me'},
  google: {scope:'openid', authorize:'https://accounts.google.com/o/oauth2/v2/auth',
    token:'https://oauth2.googleapis.com/token', profile:'https://openidconnect.googleapis.com/v1/userinfo'}
}
const origin = process.env.PUBLIC_ORIGIN || 'https://above.runictable.com'
const pending = new Map()
const results = new Map()
function banned(subject) {
  return (process.env.BANNED_ACCOUNTS || '').split(',').includes(subject)
}
function workspaceFor(subject) {
  if (banned(subject)) return
  const entry = (process.env.DM_ACCOUNTS || '').split(',').find(row=>row.startsWith(subject+'='))
  const workspace = entry?.slice(subject.length+1)
  if (entry) return valid(workspace) ? workspace : undefined
  return 'oauth_'+digest(subject)
}
async function ready() {
  await sql("CREATE TABLE IF NOT EXISTS accounts(subject TEXT PRIMARY KEY, nickname TEXT DEFAULT '', last_login INTEGER)")
  await sql('CREATE TABLE IF NOT EXISTS player_sessions(id TEXT PRIMARY KEY,subject TEXT,expires INTEGER)')
  await sql('CREATE TABLE IF NOT EXISTS dm_sessions(id TEXT PRIMARY KEY,subject TEXT,expires INTEGER)')
  await sql('DELETE FROM dm_sessions WHERE expires<=?',Date.now())
  for (const subject of (process.env.BANNED_ACCOUNTS || '').split(',').filter(Boolean)) {
    await sql('DELETE FROM dm_sessions WHERE subject=?',subject)
    await sql('DELETE FROM player_sessions WHERE subject=?',subject)
  }
  for (const row of await sql('SELECT * FROM dm_sessions')) {
    const workspace = workspaceFor(row.subject)
    if (workspace) sessions.set(row.id,{...row,role:'owner',workspace})
  }
}
setInterval(()=>{
  for (const map of [pending,results,sessions]) {
    for (const [id,item] of map) if(item.expires<=Date.now()) map.delete(id)
  }
  sql('DELETE FROM player_sessions WHERE expires<=?',Date.now()).catch(()=>console.error('Player cleanup failed'))
  sql('DELETE FROM dm_sessions WHERE expires<=?',Date.now()).catch(()=>console.error('Session cleanup failed'))
},60000).unref()

async function providerJson(url,options) {
  const response = await fetch(url,{...options,redirect:'error',signal:AbortSignal.timeout(10000)})
  if (!response.ok) throw Error('Provider request failed')
  return response.json()
}
async function identify(name,config,code) {
  const provider = providers[name]
  const data = await providerJson(provider.token,{method:'POST',
    body:new URLSearchParams({...config,grant_type:'authorization_code',code})})
  if (!data.access_token) throw Error('Missing token')
  const user = await providerJson(provider.profile,{headers:{Authorization:'Bearer '+data.access_token}})
  const subject = name === 'discord' ? user.id : user.sub
  if (typeof subject !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(subject)) throw Error('Missing subject')
  return name + ':' + subject
}
async function route(req,res,url,origins) {
  const reply = (status,body) => res.writeHead(status).end(JSON.stringify(body))
  res.setHeader('Referrer-Policy','no-referrer')
  if (url.pathname === '/auth/player/logout' && req.method==='POST') {
    const token = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization || '')?.[1]
    if (!token) return reply(401,{})
    await sql('DELETE FROM player_sessions WHERE id=?',digest(token))
    return reply(200,{})
  }
  if (url.pathname === '/auth/finish' && req.method === 'POST') {
    const verifier = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization || '')?.[1]
    const code = req.headers['x-runictable-code']
    const item = results.get(code)
    if (!item || !verifier || digest(verifier)!==item.challenge || item.expires<=Date.now()) return reply(401,{})
    results.delete(code)
    const {subject} = item
    const workspace = workspaceFor(subject)
    if (!workspace) return reply(403,{subject})
    const key = secret(), id = digest(key), expires = Date.now()+7*86400000
    await sql('INSERT INTO accounts(subject,last_login) VALUES(?,?) ON CONFLICT(subject) DO UPDATE SET last_login=excluded.last_login',subject,Date.now())
    if (item.player) {
      await sql('INSERT INTO player_sessions VALUES(?,?,?)',id,subject,expires)
      return reply(200,{key,expires})
    }
    await sql('INSERT INTO dm_sessions VALUES(?,?,?)',id,subject,expires)
    sessions.set(id,{id,role:'owner',workspace,subject,expires})
    return reply(200,{key,workspace,expires})
  }
  const match = /^\/auth\/(google|discord)\/(start|callback)$/.exec(url.pathname)
  if (!match || req.method !== 'GET') return reply(404,{})
  const [,name,action] = match
  const config = {client_id:process.env[name.toUpperCase()+'_CLIENT_ID'],
    client_secret:process.env[name.toUpperCase()+'_CLIENT_SECRET'],
    redirect_uri:origin+'/auth/'+name+'/callback'}
  const params = url.searchParams
  if (action === 'start') {
    const extension = params.get('extension'), challenge = params.get('challenge')
    const player = params.get('player')==='1'
    if ((!player && (!/^[a-p]{32}$/.test(extension || '') || !origins.has('chrome-extension://'+extension))) ||
        !/^[a-f0-9]{64}$/.test(challenge || '')) return reply(400,{})
    const redirect = player ? origin+'/play' : 'https://'+extension+'.chromiumapp.org/runictable'
    if (!config.client_id || !config.client_secret) return reply(503,{error:'Provider not configured'})
    if (pending.size+results.size>=512) return reply(429,{})
    const state = secret()
    pending.set(state,{player,name,challenge,redirect,expires:Date.now()+300000})
    const query = new URLSearchParams({client_id:config.client_id,redirect_uri:config.redirect_uri,
      scope:providers[name].scope,response_type:'code',state})
    return reply(200,{url:providers[name].authorize+'?'+query})
  }
  const state = params.get('state')
  const flow = pending.get(state)
  if (!flow || flow.name!==name || flow.expires<=Date.now()) return reply(400,{})
  pending.delete(state)
  const done = hash => res.writeHead(302,{Location:flow.redirect+'#'+hash}).end()
  if (!params.get('code')) return done('error=cancelled')
  try {
    const subject = await identify(name,config,params.get('code'))
    const code = secret()
    results.set(code,{player:flow.player,challenge:flow.challenge,subject,expires:Date.now()+60000})
    return done('code='+code)
  } catch {
    return done('error=provider')
  }
}
async function logout(id) {
  sessions.delete(id)
  await sql('DELETE FROM dm_sessions WHERE id=?',id)
}
module.exports = {ready,route,logout,origin}
