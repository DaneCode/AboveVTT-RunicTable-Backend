# AboveVTT RunicTable

The DM runs the extension on D&D Beyond. Players can join a separate browser table with an invitation link. No provider account, D&D Beyond account, or extension is needed for the guest table.

## Set the public address

Before creating invitations or enabling OAuth, put your public HTTPS origin in `/etc/abovevtt/environment`. Replace both placeholders below. Use the extension ID shown by the browser. Keep the origin free of paths and trailing slashes.

```ini
PUBLIC_ORIGIN=https://vtt.example.org
ORIGINS=https://www.dndbeyond.com,chrome-extension://EXTENSION_ID
```

Restart the service after editing. Without PUBLIC_ORIGIN the server defaults to https://above.runictable.com. Register callback URLs using your own hostname and enter the same origin in the extension.

## Register a provider

Either provider works independently. You need access to the developer console and the container. Treat the provider secrets as passwords. Never put them in the extension or send them in chat.

| Provider | Setup | Exact redirect URI |
| --- | --- | --- |
| [Discord Developer Portal](https://discord.com/developers/applications) | Create **AboveVTT RunicTable**. Under OAuth2 add the redirect URI and obtain the client ID and secret. No bot or guild access is needed. | `https://vtt.example.org/auth/discord/callback` |
| [Google Auth Platform](https://console.cloud.google.com/auth/overview) | Select a project and configure branding and audience. Add the DM as a test user if in testing. Create a **Web application** OAuth client. Add the redirect URI and obtain the client ID and secret. | `https://vtt.example.org/auth/google/callback` |

Use a terminal on the container as root. Each provider command prompts privately for its own client ID and client secret. Run just the provider commands you want. The script creates /etc/abovevtt/runictable.env with owner-only permissions. The separate /etc/abovevtt/environment keeps the existing origin allowlist.

```sh
cd /opt/abovevtt/standalone
node configure-login.js discord
node configure-login.js google
systemctl restart abovevtt
```

Restarting disconnects active sockets. The tunnel must forward /auth, /play, /play.js, /play.css, /invites, /logout and the existing API paths. Disable caching and request logging of secrets and callback queries. An interactive Cloudflare Access policy on guest pages would prevent login-free joining. Configure edge rate limits. Leave port 80 private.

## Sign-in and moderation

Keep the exact chrome-extension origin and D&D Beyond in ORIGINS. Reload the extension, sign in and select **Join as DM** on the campaign page. Each verified provider ID gets a stable private workspace. Google and Discord identities are separate. Existing DM_ACCOUNTS mappings take precedence. Reserve names beginning with oauth_ for automatic workspaces.

Run these commands as root in /opt/abovevtt/standalone. Replace PROVIDER:ID with the complete ID from the list. Names are self-selected. The list covers successful logins since this upgrade and configured bans.

```sh
node configure-login.js list
node configure-login.js ban PROVIDER:ID
systemctl restart abovevtt
```

Use unban instead of ban to restore access. Restart after each configuration change. Restarting disconnects all sockets, resets temporary table state and deletes banned sessions. Bans apply to the specified identity across DM and player sign-in. Anonymous invitations, independent keys and other provider IDs remain usable. Revoke links and keys separately.

Use `node configure-login.js map PROVIDER:ID home` only to give a trusted identity full access to your existing home workspace. Restart to apply. Mapping changes which data the account sees and does not move campaigns. The old approve command remains an alias. The remove command clears a mapping and returns the account to its automatic workspace. Use ban to deny access.

Only the provider user ID is used for access. Discord uses identify and Google uses openid. The server exchanges each authorization code and reads the provider profile. It discards provider tokens and returns a single-use code to the allowlisted extension or same-origin player page. The extension redeems the code with a random verifier. Session tokens are stored locally in the browser and hashed in SQLite. See [Discord OAuth2](https://docs.discord.com/developers/topics/oauth2), [Google OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) and [Chrome identity](https://developer.chrome.com/docs/extensions/reference/api/identity).

## Player table

Players can optionally sign in with Discord to save a display name in SQLite across invitations and devices. The player session lasts seven days and cannot access DM tools. A valid invitation is always required. Names are public at the table and are not proof of identity. Sign out on shared devices. No character sheets or chat history are saved by this feature.

Open the toolbar icon from a campaign page. Confirm the number under **Invite players**, create a link and share it privately. Save the link before leaving the settings page. The server stores only its digest. There is one 12-hour link per campaign. Creating another link replaces it immediately. Revoking it stops future requests. Anyone with the link can join, including anyone it is forwarded to. Guest names are self-selected and markers use those names. Use distinct names.

Open **Open player table** to join your players. The guest board synchronizes its own markers, last 50 messages and server-rolled dice every two seconds. These are temporary and reset on restart. They do not update the extension's tokens or chat. **Publish full player image** shares the entire current player image URL without fog, including any URL parameters. Only publish a public image safe for every guest. DM maps, tokens and notes are excluded. Videos and private images are unsupported. Scene changes are not automatically published. Hiding a map cannot recall images or URLs already viewed.

## Guest combat

Use the matching extension and enable **Combat automation** and **Allow guest requests** in the DM's live table. The guest can propose an attack, damage, healing or a death save. The DM verifies who controls the token and approves or declines. Only the DM client rolls and applies combat changes. An invitation grants no right to update a token directly.

The relay accepts one pending request per eligible actor and up to 12 at a time per table. Requests expire in 90 seconds. They are in memory and disappear on restart, scene change, lost visibility or when the DM disables requests. The server shares decisions in table chat. See the [extension guide](https://github.com/DaneCode/AboveVTT/blob/main/selfhost/README.md) for DM controls.
