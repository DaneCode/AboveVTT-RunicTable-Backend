const test=require('node:test')
const assert=require('node:assert/strict')
require.cache[require.resolve('../local')]={exports:{sql:async()=>[{doc:'{"data":"scene"}'}]}}
const live=require('../live')
const combat=require('../combat')
const hero={id:'hero',actor:true,x:.5,y:.5,size:.1,hp:12,ac:15}
const npc={...hero,id:'npc',actor:false}
const action={actor:'hero',target:'npc',kind:'attack',bonus:3,mode:'normal',amount:'1d6+2',damageType:'fire'}
function frame(room,changes={}){
  const body={scene:'scene',image:'data:image/webp;base64,AAAA',tokens:[hero,npc],combat:true,order:[],...changes}
  return live.sync(room,{},[Buffer.from(JSON.stringify(body))]).then(([status,data])=>{assert.equal(status,200);return data})
}
test('opt-in only, visible targets, safe rolls, sanitized projection and single decision',async()=>{
  const room={events:[],markers:new Map()}
  const ask=changes=>combat.request(room,{...action,...changes},'Guest')
  await frame(room,{combat:false})
  assert.equal(ask(),403)
  await frame(room)
  assert.equal(ask({actor:'npc'}),403)
  assert.equal(ask({target:'secret'}),403)
  assert.equal(ask({kind:'death'}),400)
  assert.equal(ask({amount:'1d6;alert()'}),400)
  assert.equal(ask({bonus:999}),400)
  assert.equal(ask({forceHit:true}),undefined)
  assert.equal(ask(),409)
  const view=live.view(room)
  assert.equal(view.tokens[0].hp,undefined)
  assert.equal(view.tokens[0].ac,undefined)
  assert.equal(view.action,undefined)
  const {action:proposal}=await frame(room)
  assert.equal(proposal.forceHit,undefined)
  const result={id:proposal.id,text:'Hit'}
  assert.equal((await frame(room,{result})).action,null)
  await frame(room,{result})
  assert.equal(room.events.length,1)
  assert.equal(ask(),undefined)
  assert.equal((await frame(room,{tokens:[hero]})).action,null)
  await frame(room)
  ask()
  room.actions[0].until=0
  assert.equal((await frame(room)).action,null)
  ask()
  await frame(room,{stop:true})
  assert.equal(ask(),403)
  assert.equal((await frame(room)).action,null)
})
test('guest HTTP handler queues a request for the DM and returns the decision to the table',async()=>{
  const {secret,digest}=require('../keys')
  const key=secret(), link={id:digest(key),expires:Date.now()+60000}
  require('../local').sql=async q=>q.startsWith('SELECT id,expires')?[link]:[link]
  const guests=require('../guests')
  const send=async data=>{
    const req={method:'POST',url:'/play/state',headers:{authorization:'Bearer '+key},
      async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify(data))}}
    const res={setHeader(){},writeHead(status){this.status=status;return this},end(body){this.body=body && JSON.parse(body)}}
    await guests.route(req,res,'/play/state',()=>true)
    return res
  }
  const sync=async result=>{
    const msg={scene:'scene',image:'data:image/webp;base64,AAAA',tokens:[hero,npc],order:[],combat:true,result}
    const [status,data]=await guests.manage({role:'dm',campaign:'demo'},'live',[Buffer.from(JSON.stringify(msg))])
    assert.equal(status,200)
    return data
  }
  await sync()
  const guest={type:'combat',name:'Guest',...action}
  assert.equal((await send({...guest,target:'secret'})).status,403)
  assert.equal((await send(guest)).body.events.length,0)
  const {action:request}=await sync()
  assert.equal(request.actor,'hero')
  assert.equal((await send(guest)).status,409)
  await sync({id:request.id,text:'Hero hit'})
  const log=(await send({type:'chat',name:'Guest',text:'Thanks'})).body.events
  assert.deepEqual(log[0],{dm:true,name:'Combat',text:'Hero hit'})
})
