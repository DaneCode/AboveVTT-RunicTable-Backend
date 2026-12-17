const $ = selector=>document.querySelector(selector)
const statusLine = $('#status')
const nameInput = $('#name')
const board = $('#board')
const image = $('img')
const fragment=location.hash.slice(1)
const callback=/^(code|error)=/.test(fragment)
const key = (!callback && fragment) || sessionStorage.getItem('guest')
let token=localStorage.getItem('playerSession'), loaded=false
const account=$('#account'), message=$('#accountMessage')
history.replaceState(null,'','/play')
let stopped = false, lastHistory = '', currentMap
nameInput.value = sessionStorage.getItem('nickname') || 'Player '+crypto.getRandomValues(new Uint16Array(1))[0]
let revision,selected,liveImage
function render({map,events,markers,frame}) {
  if(frame) {
    if(frame.image) liveImage=frame.image
    map=liveImage
    revision=frame.revision
  } else {
    revision=liveImage=undefined
  }
  const tokens=frame?.tokens || []
  showActions(frame,tokens)
  if(!tokens.some(t=>t.id===selected && t.movable)) selected=undefined
  $('#tip').textContent=selected?'Click a destination to request a move. Click the token again to cancel.':
    frame?'Live table · Select a teal token to request a move, or click the board to place a marker.':'Click the board to move your marker.'
  $('#combat').hidden=!frame?.order.length
  $('#combat ol').replaceChildren()
  if(frame?.order.length) {
    $('#combat strong').textContent='Combat · Round '+frame.round
    for(const turn of frame.order) {
      const row=document.createElement('li')
      row.textContent=(turn.current?'▶ ':'')+tokens.find(t=>t.id===turn.id).name+'  '+turn.initiative
      if(turn.current) row.className='current'
      $('#combat ol').append(row)
    }
  }
  $('main').hidden=false
  if (map!==currentMap) {
    currentMap=map
    image.hidden=!map
    $('#waiting').hidden=!!map
    $('#waiting').textContent='Waiting for the DM to share a map'
    if(map) image.src=map
    else image.removeAttribute('src')
  }
  const svg=$('svg')
  svg.replaceChildren()
  for (const {x,y,name,id,movable,size} of [...markers,...tokens]) {
    const dot=document.createElementNS(svg.namespaceURI,'circle')
    dot.setAttribute('cx',x*1000)
    dot.setAttribute('cy',y*700)
    dot.setAttribute('r',id?Math.max(14,500*size):13)
    if(id) {
      dot.classList.add(movable?'player':'npc')
      if(id===selected) dot.classList.add('selected')
      if(frame.order.some(t=>t.id===id && t.current)) dot.classList.add('current')
      dot.onclick=event=>{
        event.stopPropagation()
        if(!movable)return
        selected=selected===id?undefined:id
        svg.querySelectorAll('.selected').forEach(el=>el.classList.remove('selected'))
        if(selected) dot.classList.add('selected')
        $('#tip').textContent=selected?'Click to request a move for '+name+'.':'Move cancelled.'
      }
    }
    const label=document.createElementNS(svg.namespaceURI,'text')
    label.setAttribute('x',Math.min(870,Math.max(10,x*1000-20)))
    label.setAttribute('y',y<0.07 ? y*700+38 : y*700-22)
    label.textContent=name
    svg.append(dot,label)
  }
  if(JSON.stringify(events)===lastHistory) return
  lastHistory=JSON.stringify(events)
  const feed=$('#history')
  feed.replaceChildren()
  for(const event of events) {
    const row=document.createElement('p')
    const who=document.createElement('b')
    who.textContent=(event.dm?'[DM] ':'')+event.name+' '
    row.append(who,event.roll ? 'rolled d'+event.sides+' → '+event.roll : event.text)
    feed.append(row)
  }
  feed.scrollTop=feed.scrollHeight
}
image.onerror=()=>{
  image.hidden=true
  $('#waiting').hidden=false
  $('#waiting').textContent='Map unavailable. Ask the DM to share a public image.'
}
function leave() {
  stopped=true
  sessionStorage.removeItem('guest')
  $('main').hidden=true
  statusLine.textContent='This invitation is missing, expired or revoked. Ask the DM for a fresh link.'
}
async function update(action) {
  if(stopped) return
  if(!key || !/^[\w-]{43}$/.test(key)) return leave()
  try {
    if(action) sessionStorage.setItem('nickname',nameInput.value)
    const query=revision?'?revision='+encodeURIComponent(revision):''
    const response=await fetch('/play/state'+query,{method:action?'POST':'GET',
      headers:{Authorization:'Bearer '+key,...(token && {'X-Player-Session':token})},credentials:'omit',redirect:'error',
      signal:AbortSignal.timeout(8000),
      body:action && JSON.stringify({...action,name:nameInput.value.trim() || 'Guest'})})
    if(stopped) return
    if(response.status===401) return leave()
    if(response.status===403 && token) {
      clearAccount()
      message.textContent='Player session expired or blocked. You are now a guest.'
      return
    }
    if(action?.type==='combat' && response.status===409) {
      $('#actionStatus').textContent='A request is pending. Try again after DM review.'
      return
    }
    if(!response.ok) throw Error()
    sessionStorage.setItem('guest',key)
    if(action?.type==='profile') return true
    const state=await response.json()
    if(!loaded && state.nickname) nameInput.value=state.nickname
    loaded=true
    render(state)
    statusLine.textContent=action?.type==='move'?'Move sent for DM approval':token?'● Signed in with Discord':'● Connected as a guest'
    return true
  } catch { statusLine.textContent=action?'Action failed. Try again.':'Reconnecting…' }
}
board.onclick=e=>{
  const box=board.getBoundingClientRect()
  const id=selected
  selected=undefined
  update({type:id?'move':'marker',id,x:(e.clientX-box.left)/box.width,y:(e.clientY-box.top)/box.height})
}
$('form').onsubmit=async e=>{
  e.preventDefault()
  const input=$('form input'), text=input.value
  if(await update({type:'chat',text}) && input.value===text) input.value=''
}
$('#roll').onclick=()=>update({type:'roll',sides:Number($('.dice select').value)})
async function poll() {
  await update()
  if(!stopped) setTimeout(poll,1200)
}
function clearAccount() {
  localStorage.removeItem('playerSession')
  sessionStorage.removeItem('nickname')
  location.reload()
}
nameInput.onchange=()=>{
  if(token) update({type:'profile'})
}
account.onclick=async ()=>{
  account.disabled=true
  try {
    if(token) {
      const result=await fetch('/auth/player/logout',{method:'POST',headers:{Authorization:'Bearer '+token}})
      if(!result.ok) throw Error()
      return clearAccount()
    }
    const verifier=btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll('+','-').replaceAll('/','_').slice(0,43)
    sessionStorage.setItem('playerVerifier',verifier)
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))
    const challenge=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
    const result=await fetch('/auth/discord/start?player=1&challenge='+challenge)
    if(!result.ok) throw Error()
    location.assign((await result.json()).url)
  } catch {
    message.textContent='Could not reach the account service. Try again.'
    account.disabled=false
  }
}
async function join() {
  if(callback) {
    const verifier=sessionStorage.getItem('playerVerifier')
    sessionStorage.removeItem('playerVerifier')
    try {
      if(!verifier || !fragment.startsWith('code=')) throw Error()
      const result=await fetch('/auth/finish',{method:'POST',headers:{
        Authorization:'Bearer '+verifier,'X-RunicTable-Code':fragment.slice(5)}})
      if(result.status===403) {
        statusLine.textContent='This account is blocked on this server.'
        return
      }
      if(!result.ok) throw Error()
      token=(await result.json()).key
      localStorage.setItem('playerSession',token)
    } catch { message.textContent='Discord sign-in did not complete.' }
  }
  if(token) account.textContent='Sign out of Discord'
  poll()
}
const field=id=>$('#'+id)
for(const type of 'untyped acid bludgeoning cold fire force lightning necrotic piercing poison psychic radiant slashing thunder'.split(' ')){
  field('damageType').add(new Option(type,type))
}
function showActions(frame,tokens){
  const actors=tokens.filter(t=>t.actor)
  $('#actions').hidden=!frame?.combat || !actors.length
  for(const [id,list] of [['actor',actors],['target',tokens]]){
    const select=field(id)
    const values=list.map(t=>[t.id,t.name+' · '+(tokens.indexOf(t)+1)])
    const signature=JSON.stringify(values)
    if(select.dataset.list===signature) continue
    const old=select.value
    select.dataset.list=signature
    select.replaceChildren(...values.map(([value,text])=>new Option(text,value)))
    if(list.some(t=>t.id===old)) select.value=old
  }
}
$('#kind').onchange=()=>{
  const kind=$('#kind').value
  for(const id of ['target','amount','bonus','mode','damageType']){
    field(id).parentElement.hidden=kind==='death' ||
      (kind!=='attack' && ['bonus','mode'].includes(id)) || (kind==='heal' && id==='damageType')
  }
}
$('#submitAction').onclick=async()=>{
  const read=id=>field(id).value
  const kind=read('kind'), actor=read('actor')
  const status=$('#actionStatus')
  status.textContent='Sending…'
  $('#submitAction').disabled=true
  const ok=await update({type:'combat',actor,kind,target:kind==='death'?actor:read('target'),
    amount:kind==='death'?'1':read('amount').trim().toLowerCase(),
    bonus:kind==='attack'?Number(read('bonus')):0,mode:kind==='attack'?read('mode'):'normal',
    damageType:read('damageType')})
  $('#submitAction').disabled=false
  if(ok) status.textContent='Sent for DM review. Watch the chat for the result. Requests expire after 90 seconds.'
  else if(status.textContent==='Sending…') status.textContent='Check the tokens and dice, such as 2d6+3, and try again.'
}
join()
