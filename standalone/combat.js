// The relay accepts proposals only. The DM rolls and changes tokens on their own client.
const {secret}=require('./keys')
const types=new Set('untyped acid bludgeoning cold fire force lightning necrotic piercing poison psychic radiant slashing thunder'.split(' '))
function eligible(frame,action) {
  return frame?.combat && frame.tokens.some(t=>t.id===action.actor && t.actor) &&
    frame.tokens.some(t=>t.id===action.target)
}
function request(room,msg,name) {
  if(!(room.live?.until>Date.now()) || !eligible(room.live,msg)) return 403
  if(!['attack','damage','heal','death'].includes(msg.kind) ||
     !types.has(msg.damageType) || !Number.isInteger(msg.bonus) || Math.abs(msg.bonus)>50 ||
     !['normal','advantage','disadvantage'].includes(msg.mode) ||
     typeof msg.amount!=='string' || !/^(?:[1-9]\d{0,3}|(?:[1-9]|1\d|20)d(?:4|6|8|10|12|20|100)(?:[+-]\d{1,3})?)$/.test(msg.amount) ||
     (msg.kind==='death' && msg.target!==msg.actor)) return 400
  const queue=room.actions=(room.actions||[]).filter(a=>a.until>Date.now() && eligible(room.live,a))
  if(queue.length>=12 || queue.some(a=>a.actor===msg.actor)) return 409
  const {actor,target,kind,amount,bonus,damageType,mode}=msg
  queue.push({id:secret(),until:Date.now()+90000,name,actor,target,kind,amount,bonus,damageType,mode})
}
function review(room,result) {
  room.actions=(room.actions||[]).filter(a=>a.until>Date.now() && eligible(room.live,a))
  const first=room.actions[0]
  if(first && first.id===result?.id && typeof result.text==='string') {
    room.actions.shift()
    room.events.push({dm:true,name:'Combat',text:result.text.slice(0,220)})
    if(room.events.length>50) room.events.shift()
  }
  return room.actions[0] || null
}
module.exports={request,review}
