const fs = require('node:fs')
const {randomBytes, createHash} = require('node:crypto')
const directory = '/etc/abovevtt/keys/'
const digest = key => createHash('sha256').update(key).digest('hex')
const secret = () => randomBytes(32).toString('base64url')
const valid = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)

const sessions = new Map()
function lookup(id) {
  const session = sessions.get(id)
  if (session) return session.expires > Date.now() ? session : undefined
  try {
    const {campaign, workspace, role, expires} = JSON.parse(fs.readFileSync(directory + id))
    if (role === 'owner' && valid(workspace) && expires > Date.now())
      return {id, workspace, role, expires}
    if (valid(campaign) && ['dm','player'].includes(role) && expires > Date.now())
      return {id, campaign, role, expires}
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Cannot read access record')
  }
}
// A colon cannot occur in legacy campaign IDs or workspace names.
function bindCampaign(grant, campaign) {
  if (!grant) return
  if (grant.role === 'owner') {
    if (typeof campaign !== 'string' || !/^[1-9][0-9]{0,19}$/.test(campaign)) return
    return {...grant, role:'dm', external:campaign, campaign:grant.workspace + ':' + campaign}
  }
  if (campaign === grant.campaign) return {...grant, external:campaign}
}
module.exports = {sessions, lookup, digest, secret, valid, bindCampaign}

if (require.main === module) {
  const [command, campaign, arg, duration] = process.argv.slice(2)
  const owner = command === 'issue-owner'
  const days = (owner ? arg : duration) ?? '30'
  const grant = owner ? {workspace:campaign,role:'owner'} : {campaign,role:arg}
  if (valid(campaign) && (owner || (command === 'issue' && ['dm','player'].includes(arg)))
      && /^[1-9][0-9]{0,2}$/.test(days) && Number(days) <= 365) {
    const key = secret()
    const id = digest(key)
    const expires = Date.now() + Number(days)*86400000
    fs.writeFileSync(directory + id, JSON.stringify({...grant,expires}), {flag:'wx',mode:0o644})
    fs.chmodSync(directory + id, 0o644)
    console.log('ID',id,'expires',new Date(expires).toISOString())
    console.log('Key (shown once)',key)
  } else if (command === 'list') {
    for (const id of fs.readdirSync(directory)) console.log(id, fs.readFileSync(directory + id,'utf8'))
  } else if (command === 'revoke' && /^[0-9a-f]{64}$/.test(campaign || '')) {
    fs.unlinkSync(directory + campaign)
  } else {
    console.error('Usage: keys.js issue CAMPAIGN dm|player [DAYS] | issue-owner WORKSPACE [DAYS] | list | revoke ID')
    process.exitCode = 1
  }
}
