# AboveVTT RunicTable on Debian 13

See [DM sign-in and player invitations](LOGIN.md) for the Discord and Google setup.

The local adapter implements the subset of DynamoDB and API Gateway used by
the handlers. It runs one Node process and stores campaigns in
`/var/lib/abovevtt/data.sqlite`. No AWS data is imported.
Keep port 80 on a trusted network. HTTP and WebSocket traffic is plaintext
and the service requires campaign credentials.

Install nodejs, node-ws and node-sqlite3 on the host. From the repository
root, replace `vtt.example.org` with your SSH host and run the following command. Restarting disconnects clients.
Only deployed copies of the handlers have their SDK import changed.

```sh
tar -cf - standalone */app.js | ssh root@vtt.example.org 'set -e; install -d -m711 /etc/abovevtt /etc/abovevtt/keys; mkdir -p /opt/abovevtt; cd /opt/abovevtt; tar --no-same-owner -xf -; sed -i "s|aws-sdk|../standalone/local|g" */app.js; install -m644 standalone/abovevtt.service /etc/systemd/system/; systemctl daemon-reload; systemctl enable abovevtt; systemctl restart abovevtt; sleep 1; journalctl -u abovevtt -n 10 --no-pager'
```

Check `systemctl status abovevtt` and `journalctl -u abovevtt` on the host.
Use GET / for health, /services?campaign=ID&action=getSceneList for HTTP
and /prod for authenticated WebSockets.

## Access management

For a private DM server, issue one owner key per trusted device. Pick a stable
workspace name such as `home`. Run as root on the container.

```sh
cd /opt/abovevtt/standalone
node keys.js issue-owner home 365
```

An owner can administer every campaign in that workspace. Do not share this
key with players. The server checks the key on each request and derives its
storage partition from the workspace and numeric D&D Beyond ID. Campaigns
are created on first write. Issuing a replacement key for the same workspace
preserves the data. Revoke the old key separately. The workspace namespace is
distinct from legacy campaigns, even for the same campaign number. This is
private server authorization. It does not verify D&D Beyond account ownership.
No D&D Beyond login cookie or invitation secret is needed by this service.

For legacy grants scoped to one campaign, run these commands as root on the container. Replace 12345 with the campaign
ID. Use a separate key for each person. IDs accept 1–128 ASCII letters,
digits, underscores or hyphens. Keys default to 30 days (1–365 allowed).

```sh
cd /opt/abovevtt/standalone
node keys.js issue 12345 dm 30
node keys.js issue 12345 player 30
node keys.js list
node keys.js revoke KEY_ID
node check.js
```

Save the key when issued and share it privately. Only its SHA-256 digest
and grant metadata are retained under /etc/abovevtt/keys. Revoke by the
64-character ID. Existing sockets are checked on messages and every 15
seconds. The check script creates and revokes temporary grants.
No permanent keys are created by installation.

## Tunnel and frontend

Use HTTPS and WSS publicly. Bypass caching for this hostname. Keep port
80 private and restrict inbound connections to the tunnel connector.
The origin connection is plaintext. Use a local connector or a protected
network between the connector and the backend. Apply rate limits at the
edge for unauthenticated traffic. Do not log Authorization or
Sec-WebSocket-Protocol. To override the browser origin allowlist, put
`ORIGINS=https://www.dndbeyond.com,https://your-client.example` in
/etc/abovevtt/environment and restart abovevtt. Use exact trusted origins.
Non-browser clients can omit Origin and still require credentials.

Keep the key in the extension's trusted context. Never embed it in a URL,
bundle or page. The following assumes base is the HTTPS origin and key is
the individual user's secret.

```js
const headers = {Authorization: 'Bearer ' + key}
const session = await fetch(base + '/session', {headers})
if (!session.ok) throw Error('Access check failed')
const {role, workspace} = await session.json()
const params = new URLSearchParams({campaign, action:'getCurrentScene'})
const response = await fetch(base + '/services?' + params, {headers})
if (!response.ok) throw Error('Scene request failed')
const current = await response.json()
const grant = await fetch(base + '/ticket?campaign=' + encodeURIComponent(campaign), {method:'POST', headers})
if (!grant.ok) throw Error('Ticket request failed')
const {ticket} = await grant.json()
const socket = new WebSocket(base.replace(/^https:/,'wss:') + '/prod', ['abovevtt',ticket])
```

Request a fresh single-use ticket for every connection within 30 seconds
of opening it. The server selects the abovevtt subprotocol. The ticket is bound to the campaign passed to POST /ticket. No DM or
campaign query parameters are needed for the WebSocket upgrade. Use the exact campaign
string as campaignId in sendmessage frames. Keepalive is supported.

Players can GET getCurrentScene (playerscene only) and send
custom/myVTT/playerjoin to receive custom/myVTT/fetchscene with a scene
ID. Full scene data, token movement, chat and other player events are
disabled pending a player-safe data model. DMs are trusted campaign
administrators. They can use the existing sendmessage events, GET
getScene, getSceneList, export_scenes, getCampaignData and getCurrentScene,
and POST or PUT setCampaignData and migrate. HTTP writes are capped at
10 MiB and WebSocket messages at 1 MiB. Each key allows four concurrent
sockets. Handle 429 responses with backoff.
