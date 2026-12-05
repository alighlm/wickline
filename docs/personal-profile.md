# Sign in to your personal Wickline profile

Docker Compose serves Wickline through Caddy on HTTPS port 443. Use the same username and password on your Mac and phone to open the existing SQLite profile. Caddy handles TLS and Wickline checks the session before serving the app, API, or data streams. The backend uses port 5173 inside the Compose network. The existing Wickline data volume and Telegram configuration are reused.

## First start

1. If you previously used the HTTP deployment, open it in each browser that has watchlists or drawings to import, and let its profile sync finish. Browser-local preferences and pending edits belong to the old URL. Changing from HTTP to HTTPS creates a new browser storage origin.
2. Find your Mac's LAN IPv4 address in Network settings. A DHCP reservation keeps the phone bookmark and certificate address stable.
3. Run the following command to generate a bcrypt hash. Enter your chosen password at the interactive prompt.

   ```sh
   docker run --rm -it caddy:2-alpine caddy hash-password
   ```

4. Add these two lines to the existing, Git-ignored `.env` file beside `compose.yaml`. Substitute the actual address and the full hash. Keep the single quotes around the hash so Compose treats dollar signs literally.

   ```dotenv
   WICKLINE_LAN_IP=192.168.1.10
   WICKLINE_PASSWORD_HASH='<paste the bcrypt hash here>'
   ```

5. Stop any standalone Wickline launcher serving port 5173. From this checkout, run `docker compose up -d --build`. Using the same Compose project replaces the old published backend with the private service and reuses its data. Docker Desktop must be running and host port 443 must be available.
6. Export the public root certificate from the running gateway.

   ```sh
   docker compose cp gateway:/data/caddy/pki/authorities/local/root.crt ./wickline-root.crt
   ```

7. Trust that certificate on the devices you use. On macOS, import it into Keychain Access and enable trust for SSL. Transfer the public certificate to your phone using a trusted channel. On iOS, install the downloaded profile and enable the root under **Settings → General → About → Certificate Trust Settings**. On Android, install it as a CA certificate in device security settings and use a browser that trusts user-installed CAs. The CA private key stays in the gateway volume.
8. Open `https://localhost` on the Mac and `https://<WICKLINE_LAN_IP>` on the phone while connected to the same network. Enter username `owner` and the password you chose. Select **Remember this browser for 30 days** on each personal device to stay signed in across browser restarts. The 30 days run from sign-in. With the box unchecked, Wickline issues a browser-session cookie and enforces a 12-hour maximum. A private browsing session generally clears its cookies when you close it.

The login form supports 1Password. Save the username, password, and both HTTPS addresses in the same Login item. Each browser and hostname receives its own session. Open **Settings → Signed-in browsers and sign out** or visit `/account/sessions` to see active sessions, sign out, or revoke a lost device. Revocation closes that session's live price stream and blocks subsequent requests. Data already stored in a device’s browser remains on that device.

Wickline puts a random session token in a Secure, HttpOnly, same-site cookie. Only its digest is saved in `sessions.sqlite` in the existing data volume. A server restart preserves valid sessions. The login form requires a same-origin POST over the HTTPS gateway.

## Verify access

Run these checks from the checkout after exporting the public root. The first request should return 401 and the public login page should return 200. Then sign in in a browser and open `/api/health` there to see the authenticated response. The last command checks that Wickline has no published backend port.

```sh
curl --cacert wickline-root.crt -s -o /dev/null -w '%{http_code}\n' https://localhost/api/health
curl --cacert wickline-root.crt -s -o /dev/null -w '%{http_code}\n' https://localhost/account/login
docker compose ps
```

Only the gateway should publish a host port. If `http://localhost:5173` still opens, check for a separate instance of the standalone launcher or another Compose project. To rotate the password, generate a fresh hash, update `.env`, and run `docker compose up -d wickline`. Changing the password hash invalidates existing sessions. Preserve the named data volumes across updates.
