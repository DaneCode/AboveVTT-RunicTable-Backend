# AboveVTT RunicTable backend

This fork lets you run the AboveVTT campaign backend on a single self-hosted server. The standalone adapter runs the existing campaign handlers in one Node.js process, stores data in SQLite and serves HTTP and WebSocket requests. You can run it without deploying Lambda, DynamoDB or API Gateway.

Use the matching [AboveVTT extension fork](https://github.com/DaneCode/AboveVTT) to connect a D&D Beyond campaign. The DM still uses D&D Beyond. External media and optional OAuth providers require their own services.

## Run your own instance

1. Follow the [Debian installation guide](standalone/README.md) to install Node.js, the SQLite and WebSocket packages, and the systemd service.
2. Put the private HTTP listener behind an HTTPS reverse proxy or tunnel that supports WebSocket upgrades. Set `PUBLIC_ORIGIN` and `ORIGINS` in `/etc/abovevtt/environment` using the [configuration guide](standalone/LOGIN.md).
3. Choose how DMs connect. Issue owner keys for a private group or enable Discord or Google OAuth. **Enabling OAuth opens registration** to verified accounts for that provider. Each account gets its own workspace unless you configure a mapping. Administrators can list, ban and unban accounts.
4. Enter your public HTTPS origin in the extension. Verify that you can save and reload a scene before inviting players.

Players can join a browser table through expiring invitations. Live sharing sends a player-facing map with manual fog and visible tokens. Static image publishing shares the full image URL without fog. Account bans cannot identify anonymous guests.

## Data and maintenance

Back up `/var/lib/abovevtt/data.sqlite` and protect the configuration under `/etc/abovevtt/`. The database includes campaign records, account identifiers, session data and invitation records. Live frames and guest chat are temporary. Keep credentials, issued keys, database backups and production configuration outside the repository.

Run `node --test standalone/tests/auth.test.cjs` with Node.js 22.13 or newer, or Node.js 20 with the sqlite3 package installed. Tests use an in-memory database and simulated OAuth responses.

## Licensing and changes

The RunicTable standalone adapter, self-hosting instructions, authentication and guest table were added in this fork on December 17, 2026. The AboveVTT service handlers identify their license as [AGPLv3](AGPL-3.0.txt). The standalone additions use the same license. The original AWS infrastructure project retains its [Apache-2.0 declaration](package.json).
