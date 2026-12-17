// Guest credentials are intentionally separate from DM and legacy API grants.
const {randomInt} = require('node:crypto')
const {readFileSync} = require('node:fs')
const {sql} = require('./local')
const {valid,secret,digest} = require('./keys')
const {origin} = require('./auth')
const assets = new Map(['/play','/play.js','/play.css'].map(path => {
  const file = path==='/play' ? 'play.html' : path.slice(1)
  return [path, {body:readFileSync(__dirname+'/'+file),type:{
    html:'text/html',js:'text/javascript',css:'text/css'
  }[file.split('.')[1]]}]
}))
const live = require('./live')
const rooms = new Map()
function roomFor(link) {
  if (!rooms.has(link.id)) rooms.set(link.id,{expires:link.expires,events:[],markers:new Map()})
  return rooms.get(link.id)
}
async function ready() {
  await sql('CREATE TABLE IF NOT EXISTS guest_links(campaign TEXT PRIMARY KEY,id TEXT UNIQUE,expires INTEGER,map TEXT)')
  await sql('DELETE FROM guest_links WHERE expires<=?',Date.now())
}
setInterval(()=>{
  for (const [id,room] of rooms) if(room.expires<=Date.now()) rooms.delete(id)
  sql('DELETE FROM guest_links WHERE expires<=?',Date.now()).catch(()=>console.error('Guest cleanup failed'))
},60000).unref()
async function manage(user,op,req) {
  if (user.role!=='dm') return [403]
  const campaign = user.campaign
  if (op==='create') {
    const key=secret(), expires=Date.now()+12*3600000
    await sql('INSERT OR REPLACE INTO guest_links VALUES(?,?,?,NULL)',campaign,digest(key),expires)
    return [200,{link:origin+'/play#'+key,expires}]
  }
  if (op==='revoke') {
    await sql('DELETE FROM guest_links WHERE campaign=?',campaign)
    return [200,{}]
  }
  if (!['live','publish','hide'].includes(op)) return [400]
  const [link] = await sql('SELECT * FROM guest_links WHERE campaign=? AND expires>?',campaign,Date.now())
  if (!link) return [404]
  const room=roomFor(link)
  if (op==='live') return live.sync(room,link,req)
  if (room.live?.until>Date.now() && op==='publish') return [409]
  room.actions=[]
  delete room.live
  room.move=null
  let map = null
  if (op==='publish') {
    // Snapshot only the explicitly published player image, never scene or token records.
    const [row] = await sql("SELECT doc FROM records WHERE campaign=? AND id='playerscene'",campaign)
    const current = row && JSON.parse(row.doc).data
    const scene = current?.players || current
    if (!valid(scene)) return [422]
    const [record] = await sql('SELECT doc FROM records WHERE campaign=? AND id=?',campaign,'scenes#'+scene+'#scenedata')
    const data = record && JSON.parse(record.doc).data
    if (!data || String(data.player_map_is_video)==='1' || typeof data.player_map!=='string' ||
        !URL.canParse(data.player_map)) return [422]
    const url = new URL(data.player_map)
    if (url.protocol!=='https:' || url.username || url.password || url.href.length>8192) return [422]
    map = url.href
  }
  await sql('UPDATE guest_links SET map=? WHERE id=?',map,link.id)
  rooms.get(link.id)?.markers.clear()
  return [200,{}]
}
async function route(req,res,path,consume) {
  res.setHeader('Referrer-Policy','no-referrer')
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src data: https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
  const asset = assets.get(path)
  if (asset && req.method==='GET') {
    res.setHeader('Content-Type',asset.type+'; charset=utf-8')
    return res.end(asset.body)
  }
  const fail = code => res.writeHead(code).end()
  if (path!=='/play/state' || !['GET','POST'].includes(req.method)) return fail(404)
  const key = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization || '')?.[1]
  if (!key) return fail(401)
  const id = digest(key)
  const [link] = await sql('SELECT id,expires,map FROM guest_links WHERE id=? AND expires>?',id,Date.now())
  if (!link) return fail(401)
  if (!consume(id,req.method==='GET'?1:5)) return fail(429)
  let player
  const token=req.headers['x-player-session']
  if(token!==undefined) {
    if(!/^[\w-]{43}$/.test(token)) return fail(403)
    ;[player]=await sql('SELECT subject,nickname FROM player_sessions JOIN accounts USING(subject) WHERE id=? AND expires>?',digest(token),Date.now())
    if(!player) return fail(403)
  }
  const room = roomFor(link)
  if (req.method==='POST') {
    const chunks=[]
    let size=0
    for await (const chunk of req) {
      size+=chunk.length
      if(size>2048) return fail(413)
      chunks.push(chunk)
    }
    const msg=JSON.parse(Buffer.concat(chunks).toString())
    if (typeof msg?.name!=='string' || !msg.name.trim()) return fail(400)
    const name=msg.name.trim().slice(0,32)
    if(player && player.nickname!==name) {
      await sql('UPDATE accounts SET nickname=? WHERE subject=?',name,player.subject)
      player.nickname=name
    }
    if(msg.type==='profile' && player) return res.end('{}')
    if(msg.type==='combat') {
      const error=require('./combat').request(room,msg,name)
      if(error) return fail(error)
    } else if(msg.type==='move') {
      const error=live.requestMove(room,msg,name)
      if(error) return fail(error)
    } else if(msg.type==='marker' && Number.isFinite(msg.x) && Number.isFinite(msg.y) &&
       msg.x>=0 && msg.x<=1 && msg.y>=0 && msg.y<=1) {
      if(!room.markers.has(name) && room.markers.size>=32) return fail(409)
      room.markers.set(name,{name,x:msg.x,y:msg.y})
    } else if(msg.type==='roll' && [4,6,8,10,12,20,100].includes(msg.sides)) {
      room.events.push({name,roll:randomInt(1,msg.sides+1),sides:msg.sides})
    } else if(msg.type==='chat' && typeof msg.text==='string' && msg.text.trim()) {
      room.events.push({name,text:msg.text.trim().slice(0,300)})
    } else return fail(400)
    if(room.events.length>50) room.events.shift()
  }
  const frame=live.view(room,new URL(req.url,origin).searchParams.get('revision'))
  res.end(JSON.stringify({nickname:player?.nickname,map:frame ? null : link.map,events:room.events,markers:[...room.markers.values()],frame}))
}
module.exports={ready,manage,route}
