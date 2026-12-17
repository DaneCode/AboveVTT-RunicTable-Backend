const test=require('node:test')
const assert=require('node:assert/strict')
const {digest,secret,lookup}=require('../keys')
const extension='a'.repeat(32)
const origins=new Set(['chrome-extension://'+extension])
const base='https://above.runictable.com'
function temporaryStore(){
  if(require('node:module').isBuiltin('node:sqlite')){
    const db=new (require('node:sqlite').DatabaseSync)(':memory:')
    return async (query,...args)=>db.prepare(query).all(...args)
  }
  const db=new (require('sqlite3').Database)(':memory:')
  return (query,...args)=>new Promise((resolve,reject)=>
    db.all(query,args,(error,rows)=>error?reject(error):resolve(rows)))
}
const sql=temporaryStore()
require.cache[require.resolve('../local')]={exports:{sql}}
const auth=require('../auth')
async function request(path,headers={},method='GET') {
  const res={setHeader(){},writeHead(status,headers){this.status=status;this.headers=headers;return this},
    end(data){if(data)this.data=JSON.parse(data)}}
  await auth.route({method,headers},res,new URL(path,base),origins)
  return res
}
for(const provider of ['google','discord']) test(provider+' sign-in, workspace isolation, bans, replay and logout',async t=>{
  process.env[provider.toUpperCase()+'_CLIENT_ID']='example'
  process.env[provider.toUpperCase()+'_CLIENT_SECRET']='private'
  process.env.DM_ACCOUNTS=provider+':123=demo'
  await auth.ready()
  let approved=false
  t.mock.method(global,'fetch',async (url,options)=>{
    if(options.method==='POST'){
      assert.equal(options.body.get('client_secret'),'private')
      assert.equal(options.body.get('redirect_uri'),base+'/auth/'+provider+'/callback')
      return Response.json({access_token:'temporary'})
    }
    assert.equal(options.headers.Authorization,'Bearer temporary')
    return Response.json({[provider==='discord'?'id':'sub']:approved?'123':'456'})
  })
  for(const mode of ['new','return','mapped','player','blocked','blockedPlayer']){
    const permitted=mode==='mapped'
    const player=mode==='player'||mode==='blockedPlayer'
    process.env.BANNED_ACCOUNTS=mode.startsWith('blocked')?provider+':456':''
    if(mode==='blocked'){
      require('../keys').sessions.clear()
      await auth.ready()
      assert.equal((await sql('SELECT * FROM dm_sessions WHERE subject=?',provider+':456')).length,0)
      assert.equal((await sql('SELECT * FROM player_sessions WHERE subject=?',provider+':456')).length,0)
    }
    approved=permitted
    const verifier=secret()
    const start='/auth/'+provider+'/start?extension='+extension+'&challenge='+digest(verifier)
    assert.equal((await request(start.replace(extension,'b'.repeat(32)))).status,400)
    const {data}=await request(player?start.replace('extension='+extension,'player=1'):start)
    assert.ok(!data.url.includes('private'))
    const state=new URL(data.url).searchParams.get('state')
    const path='/auth/'+provider+'/callback?code=test&state='+state
    const redirect=await request(path)
    assert.equal(redirect.status,302)
    assert.equal((await request(path)).status,400)
    const code=new URL(redirect.headers.Location).hash.slice(6)
    const finish=v=>request('/auth/finish',{'x-runictable-code':code,authorization:'Bearer '+v},'POST')
    assert.equal((await finish(secret())).status,401)
    const result=await finish(verifier)
    assert.equal((await finish(verifier)).status,401)
    if(mode.startsWith('blocked')){
      assert.equal(result.status,403)
      assert.equal(result.data.subject,provider+':456')
      continue
    }
    assert.equal(result.status,200)
    const id=digest(result.data.key)
    if(player){
      assert.equal(lookup(id),undefined)
      const guests=require('../guests')
      await guests.ready()
      const invite=secret()
      await sql('INSERT OR REPLACE INTO guest_links VALUES(?,?,?,NULL)','demo:1',digest(invite),Date.now()+60000)
      async function state(token,body){
        const req={headers:{authorization:'Bearer '+invite,'x-player-session':token},url:'/play/state',
          method:body?'POST':'GET',async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify(body))}}
        const res={setHeader(){},writeHead(status){this.status=status;return this},end(data){this.result=data?JSON.parse(data):this.status}}
        await guests.route(req,res,'/play/state',()=>true)
        return res.result
      }
      assert.equal(await state(secret()),403)
      await state(result.data.key,{type:'profile',name:'River'})
      assert.equal((await state(result.data.key)).nickname,'River')
      continue
    }
    assert.equal(lookup(id).workspace,permitted?'demo':'oauth_'+digest(provider+':456'))
    if(mode==='return') continue
    await auth.logout(id)
    assert.equal(lookup(id),undefined)
  }
})
