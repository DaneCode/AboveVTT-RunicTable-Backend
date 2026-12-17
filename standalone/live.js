// In-memory public projections only. Never send raw scene, combat or token records.
const {secret,valid} = require('./keys')
const combat=require('./combat')
const {sql} = require('./local')
const point = p => [p?.x,p?.y].every(n => Number.isFinite(n) && n>=0 && n<=1)
const label = text => typeof text==='string' ? text.trim().slice(0,48) : ''
const active = room => room.live && room.live.until>Date.now()

async function sync(room,link,req) {
  const chunks=[]
  let size=0
  for await(const chunk of req) {
    size+=chunk.length
    if(size>3000000) return [413]
    chunks.push(chunk)
  }
  const msg=JSON.parse(Buffer.concat(chunks).toString())
  if (msg.stop) {
    delete room.live
    room.actions=[]
    room.move=null
    return [200,{}]
  }
  const [row]=await sql("SELECT doc FROM records WHERE campaign=? AND id='playerscene'",link.campaign)
  const current=row && JSON.parse(row.doc).data
  if (!valid(msg.scene) || msg.scene!==(current?.players || current)) {
    delete room.live
    room.actions=[]
    room.move=null
    return [409]
  }
  if(!active(room) || room.live.scene!==msg.scene) {
    if (!msg.image) return [428]
    room.actions=[]
    room.move=null
    room.markers.clear()
  }
  if (msg.image && !/^data:image\/webp;base64,[a-zA-Z0-9+/]+=*$/.test(msg.image)) return [400]
  if(!Array.isArray(msg.tokens) || msg.tokens.length>500 || !Array.isArray(msg.order)) return [400]
  const tokens=msg.tokens.map(t=>{
    if(!point(t) || !valid(t.id) || !Number.isFinite(t.size)) throw TypeError()
    return {id:t.id,name:label(t.name),x:t.x,y:t.y,size:Math.min(.5,Math.max(.005,t.size)),movable:t.movable===true,actor:msg.combat===true && t.actor===true}
  })
  const visible=new Set(tokens.map(t=>t.id))
  const order=msg.order.slice(0,500).filter(t=>visible.has(t.id))
    .map(t=>({id:t.id,initiative:label(t.initiative),current:t.current===true}))
  if (link.map) await sql('UPDATE guest_links SET map=NULL WHERE id=?',link.id)
  room.live={combat:msg.combat===true,scene:msg.scene,until:Date.now()+12000,image:msg.image || room.live.image,
    revision:msg.image ? secret() : room.live.revision,tokens,order,round:label(msg.round)}
  if (msg.chat && label(msg.chat)) {
    room.events.push({name:'DM',dm:true,text:String(msg.chat).slice(0,300)})
    if(room.events.length>50) room.events.shift()
  }
  if(room.move && (room.move.request===msg.ack || room.move.until<Date.now() ||
      !tokens.some(t=>t.id===room.move.id && t.movable))) room.move=null
  return [200,{action:combat.review(room,msg.result),events:room.events,move:room.move,markers:[...room.markers.values()]}]
}
function requestMove(room,msg,name){
  if(!active(room) || !point(msg) || !room.live.tokens.some(t=>t.id===msg.id && t.movable)) return 400
  if(room.move?.until>Date.now()) return 409
  room.move={request:secret(),id:msg.id,name,x:msg.x,y:msg.y,until:Date.now()+30000}
}
function view(room,revision) {
  if (!active(room)) return null
  const {tokens,order,round,image,revision:version}=room.live
  return {combat:room.live.combat,tokens,order,round,revision:version,image:revision===version ? undefined : image}
}
module.exports={sync,requestMove,view}
