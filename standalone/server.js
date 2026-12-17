const {randomUUID} = require('node:crypto')
const {WebSocketServer} = require('ws')
const {ready, sockets} = require('./local')
const {lookup, digest, secret, valid, bindCampaign} = require('./keys')
const services = require('../abovevttServices/app').handler
const connect = require('../onconnect/app').handler
const disconnect = require('../ondisconnect/app').handler
const send = require('../sendmessage/app').handler
const origins = new Set((process.env.ORIGINS || 'https://www.dndbeyond.com').split(','))
const allowed = req => req.headers.origin === undefined || origins.has(req.headers.origin)
const auth = require('./auth')
const guests = require('./guests')
const tickets = new Map()
const budgets = new Map()
const reads = new Set(['getSceneList','getScene','getCampaignData','export_scenes','getCurrentScene'])
const writes = new Set(['setCampaignData','migrate'])
function consume(id, cost = 1) {
  const now = Date.now()
  const old = budgets.get(id) || {time:now, left:120}
  const left = Math.min(120,old.left + (now-old.time)/50) - cost
  if (left < 0) return false
  budgets.set(id,{time:now,left})
  return true
}
const server = require('node:http').createServer({requestTimeout:30000,headersTimeout:10000},async (req,res) => {
  res.setHeader('Cache-Control','no-store')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Content-Type','application/json')
  res.setHeader('Vary','Origin')
  const fail = code => res.writeHead(code).end()
  const [path] = req.url.split('?')
  if (path.startsWith('/play')) {
    if (req.headers.origin && req.headers.origin!==auth.origin) return fail(403)
    return guests.route(req,res,path,consume).catch(err=>fail(err instanceof SyntaxError ? 400 : 500))
  }
  if (!allowed(req)) return fail(403)
  if (req.headers.origin) res.setHeader('Access-Control-Allow-Origin',req.headers.origin)
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type, X-RunicTable-Code')
    res.setHeader('Access-Control-Allow-Methods','GET, POST, PUT')
    return fail(204)
  }
  if (req.url === '/' && req.method === 'GET') return res.end('{"ok":true}')
  if (path.startsWith('/auth/')) {
    if (!consume('auth',2)) return fail(429)
    try { return await auth.route(req,res,new URL(req.url,auth.origin),origins) }
    catch { return fail(500) }
  }
  if (!['/services','/ticket','/session','/invites','/logout'].includes(path)) return fail(404)
  const key = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization || '')?.[1]
  const grant = key && lookup(digest(key))
  if (!grant) return fail(401)
  if (!consume(grant.id, 4)) return fail(429)
  try {
    if (path === '/logout') {
      if (req.method !== 'POST' || !grant.subject) return fail(403)
      await auth.logout(grant.id)
      return res.end('{}')
    }
    if (path === '/session') {
      if (req.method !== 'GET') return fail(405)
      const {role,workspace,campaign,expires} = grant
      return res.end(JSON.stringify({role,workspace,campaign,expires}))
    }
    const params = new URL(req.url,'http://localhost').searchParams
    // Older clients omit the campaign on tickets for single-campaign grants.
    const campaign = params.get('campaign') ?? (path === '/ticket' ? grant.campaign : undefined)
    const user = bindCampaign(grant, campaign)
    if (!user) return fail(403)
    if (path === '/invites') {
      if (req.method !== 'POST') return fail(405)
      const [status,result] = await guests.manage(user,params.get('op'),req)
      return res.writeHead(status).end(JSON.stringify(result))
    }
    if (path === '/ticket') {
      if (req.method !== 'POST') return fail(405)
      if (tickets.size >= 512) return fail(429)
      const ticket = secret()
      tickets.set(ticket,{id:user.id,campaign,until:Date.now()+30000})
      return res.end(JSON.stringify({ticket}))
    }
    const action = params.get('action')
    if (user.role !== 'dm' && action !== 'getCurrentScene') return fail(403)
    if (reads.has(action) ? req.method !== 'GET' :
        !writes.has(action) || !['POST','PUT'].includes(req.method)) return fail(405)
    const scene = params.get('scene')
    if (action === 'getScene' && !valid(scene)) return fail(400)
    let body
    if (writes.has(action)) {
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 10485760) return fail(413)
        chunks.push(chunk)
      }
      if (!lookup(user.id)) return fail(401)
      body = Buffer.concat(chunks).toString()
      if (action === 'migrate') {
        const scenes = JSON.parse(body)
        if (!Array.isArray(scenes) || scenes.some(s => !s || (s.id && !valid(s.id)))) return fail(400)
      }
    }
    const result = await services({queryStringParameters:{campaign:user.campaign,action,scene},body})
    if (user.role === 'player') return res.end(JSON.stringify({playerscene:result.playerscene}))
    if (result.statusCode) return res.writeHead(result.statusCode).end(result.body)
    res.end(JSON.stringify(result))
  } catch (err) {
    fail(err instanceof SyntaxError || err instanceof TypeError ? 400 : 500)
  }
})
server.maxConnections = 256
server.setTimeout(60000)
const ws = new WebSocketServer({noServer:true,maxPayload:1048576,perMessageDeflate:false})
server.on('upgrade',(req,socket,head) => {
  socket.on('error',()=>socket.destroy())
  const reject = () => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
  if (req.url !== '/prod' || !allowed(req)) return reject()
  const token = /^abovevtt,\s*([\w-]{43})$/.exec(req.headers['sec-websocket-protocol'] || '')?.[1]
  const ticket = tickets.get(token)
  if (!ticket || ticket.until <= Date.now()) return reject()
  tickets.delete(token)
  const user = bindCampaign(lookup(ticket.id), ticket.campaign)
  if (!user || !consume(user.id,10) || ws.clients.size >= 128 ||
      [...ws.clients].filter(s => s.user?.id === user.id).length >= 4) return reject()
  ws.handleUpgrade(req,socket,head,client => attach(client,user))
})
function attach(socket,user) {
  socket.user = user
  socket.alive = true
  socket.on('pong',()=>{socket.alive=true})
  socket.on('error',()=>socket.terminate())
  const connectionId = randomUUID()
  sockets.set(connectionId,socket)
  const requestContext = {connectionId}
  const queryStringParameters = {campaign:user.campaign, DM:user.role === 'dm'}
  let pending = connect({requestContext,queryStringParameters}).then(result => {
    if (result.statusCode !== 200) socket.close(1011)
  }).catch(() => socket.close(1011))
  let queued = 0
  socket.on('message',(bytes,binary) => {
    if (binary || queued >= 8 || !consume(user.id,1+bytes.length/65536)) return socket.terminate()
    queued++
    pending = pending.then(async () => {
      if (socket.readyState !== 1 || !lookup(user.id)) return socket.close(1008)
      const msg = JSON.parse(bytes.toString())
      if (msg.action === 'keepalive') return
      if (msg.action !== 'sendmessage' || msg.campaignId !== user.external) return socket.close(1008)
      msg.campaignId = user.campaign
      if (user.role === 'player') {
        if (msg.eventType !== 'custom/myVTT/playerjoin') return socket.close(1008)
        const {playerscene} = await services({queryStringParameters:{campaign:user.campaign,action:'getCurrentScene'}})
        socket.send(JSON.stringify({eventType: 'custom/myVTT/fetchscene',data:{sceneid:playerscene}}))
        return
      }
      await send({body:JSON.stringify(msg),requestContext:{connectionId,requestTimeEpoch:Date.now()}})
    }).catch(() => socket.close(1007)).finally(()=>queued--)
  })
  socket.on('close', () => {
    sockets.delete(connectionId)
    pending.then(() => disconnect({requestContext})).catch(()=>console.error('Disconnect failed'))
  })
}
setInterval(() => {
  for (const [key,t] of tickets) if (t.until <= Date.now()) tickets.delete(key)
  for (const [id,b] of budgets) if (Date.now()-b.time > 60000) budgets.delete(id)
  for (const s of ws.clients) {
    if (!s.alive || !lookup(s.user.id)) s.terminate()
    else { s.alive=false; s.ping() }
  }
},15000)
ready().then(auth.ready).then(guests.ready).then(() => server.listen(80,'0.0.0.0'))
