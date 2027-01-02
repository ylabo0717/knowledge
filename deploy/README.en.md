# Deploying and operating knowledge

[日本語](./README.md) | English

Deploy and operate knowledge on a single on-premises Linux server using Docker Compose. Users access the service via HTTPS from a browser and log in using an email code or SSO.

## Table of Contents

- [Initial Deployment](#initial-deployment) — [Preparation](#requirements) · [release bundle](#download-the-release-bundle) · [startup](#start-the-services) · [initial login](#logging-in-without-email) · [email settings](#configure-email-and-login) · [pre-launch checklist](#pre-launch-checklist)
- [Login and Email](#login-and-email) — [Sender details](#email-sender) · [login restrictions](#login-restrictions-and-risks) · [identity verification](#identity-verification-for-sensitive-actions) · [SSO](#sso) · [multi-factor authentication](#requiring-multi-factor-authentication-for-administrators)
- [Feature Settings](#feature-settings) — [Semantic search](#semantic-search) · [destination restrictions](#restrict-destinations) · [attachments](#attachment-settings)
- [Operation and Maintenance](#operation-and-maintenance) — [Monitoring](#monitoring) · [maintenance page](#showing-a-maintenance-page) · [updates](#updating-to-a-new-version) · [reverting to previous versions](#reverting-to-a-previous-version) · [certificates](#changing-certificates) · [passwords and keys](#changing-passwords-or-keys)
- [Data Backup and Restoration](#data-backup-and-restoration) — [Backup](#backup) · [encryption](#encrypting-backups) · [restoration](#restore-from-a-backup) · [test restores](#testing-a-restore)
- [Troubleshooting](#troubleshooting) — [Service outages](#investigating-issues) · [response delays](#slow-responses) · [login notifications](#login-alerts) · [SSO failures](#sso-login-failures) · [logs](#viewing-logs)
- [Service Architecture](#service-architecture) — Roles and connections of each container

## Initial Deployment

### Requirements

- An x64 (amd64) Linux server with Docker and Compose v2 installed
- A hostname accessed from a browser and a server certificate for that hostname (a private CA-issued certificate is acceptable)
- An SMTP server for login codes and notifications (configured after the initial login)

Expose only ports 80 and 443 of `caddy` to the outside.

### Download the release bundle

Download only `knowledge-<version>.tar.gz` from [GitHub Releases](https://github.com/ylabo0717/knowledge/releases) and copy it to the server. For `<version>`, use the number excluding the leading `v` of the tag (e.g., `v1.2.0` → `knowledge-1.2.0.tar.gz`).

No build is required. Docker Compose pulls the knowledge image from `ghcr.io` and other images from Docker Hub according to the digests specified in the distributed `compose.yaml`.

You can verify whether the distribution files were created by the official repository using [GitHub CLI](https://cli.github.com/).

```bash
gh attestation verify knowledge-<version>.tar.gz --repo ylabo0717/knowledge --signer-workflow ylabo0717/knowledge/.github/workflows/release.yml
```

From the same page, you can also obtain the software bill of materials (`sbom.cdx.json`) and vulnerability scan results per image at release (`image-scan-<version>.tar.gz`, including OS packages).

### Start the services

Extract the distribution files to `/opt/knowledge` on the server, and create directories for configuration files and certificates. Set permissions for `.env` so that only the owner can read and write to it, as it stores passwords and keys.

```bash
mkdir -p /opt/knowledge
tar -xzf knowledge-<version>.tar.gz -C /opt/knowledge --strip-components=1
cd /opt/knowledge
install -m 600 .env.example .env
mkdir -p -m 700 certs  # Ensure only the owner can access the certificate and private key.
mkdir -p ca
```

**Configure each item in `.env` according to its description before startup.**

- Specify the hostname matching the certificate in `SITE_ADDRESS`. Replace subsequent `<SITE_ADDRESS>` references with this value.
- Specify administrator addresses for the initial login in `ADMIN_EMAILS`.
- `SETTINGS_SECRET` must be generated using `openssl rand -hex 32`.

Save the server certificate followed by the intermediate certificate to `certs/cert.pem`, and place the private key in `certs/key.pem`. If the SMTP server or Webhook destinations use certificates issued by a private CA, also save that CA's certificate to `ca/ca.pem`.

Subsequent commands are executed in `/opt/knowledge` on the server unless specified otherwise.

```bash
docker compose up -d
docker compose ps -a
```

`migrate` and `create-bucket` will reach `Exited (0)` once initial setup is complete. Startup is complete if other services are running (`running`) and `api` and `web` are `healthy`.

If `migrate`, `api`, or `worker` fail to start, run `docker compose logs migrate api worker` and review the settings shown on lines containing `FATAL`.

### Logging in Without Email

For the first time, issue an administrator link on the server. This can also be used if emails are not delivered or login fails due to configuration errors. Replace `admin@example.com` with an address in `ADMIN_EMAILS` or the current administrator's address.

```bash
docker compose exec api node --import tsx src/login-link.ts admin@example.com
```

Open the URL in a browser within 10 minutes and click "Log in". The link can only be used once. **Anyone who knows the URL can log in as an administrator, so do not pass it to others.**

Login cookies have the `Secure` attribute. Login is not possible via HTTP or with a hostname different from the certificate.

### Configure Email and Login

Open "Global settings" in the admin dashboard.

1. In "Email", enter the SMTP server and sender info, verify that a test email reaches you, and then save.
2. In "Login", enter the domain of email addresses that other users use for login.
3. Log out once and confirm that you can log in using the code received via email.

If "Failed to start encrypted communication" appears, check the port and encryption method. If the combination is correct, save the SMTP server's CA certificate in PEM format to `ca/ca.pem` and run `docker compose restart api worker`. Do not disable certificate verification to prevent sending codes to a fake server.

### Pre-launch checklist

- Check the [email sender details](#email-sender) to prevent login codes from being filtered into spam.
- Review [constraints and notes on login methods](#login-restrictions-and-risks), and set up [SSO](#sso) or [multi-factor authentication](#requiring-multi-factor-authentication-for-administrators) according to organizational policies.
- [Set up monitoring](#monitoring) to receive notifications even if the server stops.
- Configure daily [backups](#backup) and [test restoration](#testing-a-restore) on another machine.

[Back to Table of Contents](#table-of-contents)

## Login and Email

### Email Sender

As a spam countermeasure, check the DNS settings of the sender domain with your email administrator.

- **SPF:** The domain authorizes the outbound SMTP server to send email.
- **DKIM:** The sending server signs emails, and the public key is registered in DNS.
- **DMARC:** The SPF or DKIM domain aligns with the sender's domain.

Before starting use, send a login code to yourself and check if `spf=pass`, `dkim=pass`, and `dmarc=pass` are present in the `Authentication-Results` header of the received email. Emails routed only through internal servers may lack these results.

### Login restrictions and risks

- **Email authentication:** Anyone who can read the email can log in, and code input into phishing sites cannot be prevented. NIST SP 800-63B-4 does not permit email authentication. To avoid these risks, restrict login to SSO.
- **Shared addresses:** To prevent logins via mailing lists, require initial approval in "Global settings" → "Login".
- **People who stop using knowledge:** Disable their accounts in the admin dashboard and never reuse their addresses. No one can log in with a disabled address. New accounts cannot use aliases that differ only in the part from `+` up to but not including `@`, except for addresses listed in `ADMIN_EMAILS`.
- **Service suspension:** Even if disabled in the ID provider, sessions persist up to 7 days (SSO) or up to 30 days for email codes. For immediate suspension, disable the user in knowledge as well.
- **Lost devices:** Select **Revoke access** in the admin dashboard to end all sessions, revoke all API tokens, and unlink any SSO account linked later. The user can log in again immediately, but linking the account again requires a verification code sent by email. If email is not configured, administrators can log in with a [link issued on the server](#logging-in-without-email) and link it again. Other users cannot link it again until email is configured. For SSO, also log the user out at the identity provider.
- **Repeated incorrect codes:** If a third party repeatedly enters incorrect codes, the account holder cannot log in using codes for up to 24 hours. An email is sent to the account holder every time a code is requested.
- **Configuration conflicts:** If two administrators simultaneously disable SSO and remove login domains, all users may become unable to log in. Log in using a [link issued on the server](#logging-in-without-email) and fix the settings.

### Identity verification for sensitive actions

If more than 15 minutes have passed since login, you must log in again before performing the following operations. This prevents third parties from escalating privileges using open screens or stolen cookies.

- Issue API tokens
- Read private notes of other users as an administrator with an audit log record
- Approve users, enable users, change roles, or transfer notes
- Modify "Login", "Email", "SSO", "Semantic search", or email templates in Global settings

In emergencies, administrators can reject requests, disable accounts, or select **Revoke access** without logging in again. Logging in with a one-time administrator link also counts as identity verification.

To complete identity verification via SSO, the ID provider must return the authentication time (`auth_time`) in response to a re-login request (`prompt=login`, `max_age`). [Google does not comply with this request](https://developers.google.com/identity/siwg/security-bundle). When using Google Workspace, register the domain in "Login" and perform identity verification via email code. If restricted to SSO only, users other than administrators will not be able to issue API tokens.

### SSO

When using an ID provider supporting OpenID Connect (Entra ID, Keycloak, Google Workspace, etc.), configure SSO using the following steps. Once configured, "Log in with SSO" will be displayed on the login screen.

1. Register knowledge with the ID provider as a Web application using a client secret. Specify `https://<SITE_ADDRESS>/api/v1/auth/oidc/callback` as the redirect URI.
2. Open "SSO" from "Global settings" in the admin dashboard, and enter the Issuer URL, Client ID, and Client Secret. For the Issuer URL, specify one that can be accessed by appending `/.well-known/openid-configuration` to the end. Click "Check Connection", and save once connected.
3. Before logging out, try logging in with SSO in another browser. If the email address matches your current account, enter the verification code sent to that address.

When managing via files, specify `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, and `OIDC_TRUST_EMAIL` in `.env`, and restart with `docker compose up -d`. Settings in `.env` take precedence and cannot be changed from the admin dashboard.

To restrict login methods to SSO, clear the domain in "Login" under "Global settings" in the admin dashboard. If managing via files, set `LOGIN_EMAIL_DOMAINS` to empty. Even when logging in with SSO only, email settings are required to send notifications.

When logging in to SSO for the first time with the same email address as an existing user, knowledge sends a verification code to that address. The code will arrive even if the login domain is empty. When the user enters the code, the existing account and the SSO account are linked.

If linking relies solely on address matching, someone who can claim another person's address on the ID provider can use that person's account. Since people who take over a former user's address will also receive verification codes, disable the accounts of former users.

Verification occurs only on the first login; subsequent logins identify users by the issuer and user ID (`iss` and `sub`). If the issuer is changed, all users must verify again.

To link without using email, open `/login?confirm=1` in the same browser within 15 minutes of login and click "Log in with SSO". Administrators can log in first using a [link issued on the server](#logging-in-without-email).

The display name for users newly created via SSO uses the full name (`name`) from the ID provider. The user can change it upon initial login. No additional configuration is required to retrieve full names in Entra ID.

- **Restrict SSO access at your identity provider.** Domains specified in "Login" do not apply to SSO. In Google Workspace, set the OAuth audience to "Internal". If set to "External", any Google account can log in. If requiring administrator approval for initial login, require approval in "Login" under "Global settings".
- Selecting "Also those it doesn't report on" (`true`) for "Email addresses to accept" (`OIDC_TRUST_EMAIL`) must be limited to ID providers where only administrators configure addresses. With this setting, the address is trusted even if the ID provider does not return `email_verified`. If users can change it themselves, they can register someone else's address and log in as that person.

#### Entra ID Settings

The following steps are based on Microsoft documentation and have not yet been verified in an actual Entra ID environment.

1. Register a new app under "App registrations" in Microsoft Entra admin center. Set the account type to single tenant (accounts in this organizational directory only), select "Web" as the redirect URI type, and enter `https://<SITE_ADDRESS>/api/v1/auth/oidc/callback`.
2. Create a client secret under "Certificates & secrets" and note the "Value". If the expiration period (up to 2 years) elapses, no one will be able to log in via SSO, so reissue it before expiration.
3. Add the optional claim `email` to the ID token under "Token configuration". If a user's "Email" is empty, that user cannot log in.
4. Replace `<tenant-id>` in `https://login.microsoftonline.com/<tenant-id>/v2.0` with your organization's tenant ID, and specify it as the Issuer URL in "SSO" under knowledge admin dashboard. Enter the Client ID (Application ID) and the client secret noted in step 2, and select "Also those it doesn't report on".
5. To restrict users, require assignment in "Enterprise applications" properties, and assign allowed users or groups.

To prevent logins from other organizations, knowledge does not accept configurations specifying `common` or `organizations` instead of tenant ID.

#### Requiring Multi-Factor Authentication for Administrators

Multi-factor authentication cannot be added to email code logins. If requiring multi-factor authentication for administrators, configure it on the ID provider side and disable email code logins.

1. Require multi-factor authentication for this app on the ID provider. If possible, use passkeys or security keys that prevent phishing attacks from capturing credentials. In Entra ID, use Conditional Access.
2. Configure the ID provider to include the authentication time (`auth_time`) in ID tokens. In Entra ID, add the optional claim `auth_time` under "Token configuration". Without the authentication time, [identity verification before important operations](#identity-verification-for-sensitive-actions) cannot be completed via SSO.
3. Log in to SSO in another browser and confirm that tokens can be issued in "Connect AI (MCP)".
4. Clear the domain in "Login" under "Global settings" to limit the login method to SSO. If email login remains enabled, administrators can also log in using only codes.

If the ID provider goes down, log in using a [link issued on the server](#logging-in-without-email) and log out after recovery operations. Anyone with server access can issue this link, so require equivalent authentication for connecting to the server.

[Back to Table of Contents](#table-of-contents)

## Feature Settings

### Semantic Search

Semantic search is optional. If unconfigured, "Recommended" uses only full-text search.

#### Start TEI

[TEI (text-embeddings-inference)](https://github.com/huggingface/text-embeddings-inference) is not included in the distribution files. Because note content and search terms are sent, run it within the internal network. `api` and `worker` do not record note content and search terms in logs.

This example uses [cl-nagoya/ruri-v3-130m](https://huggingface.co/cl-nagoya/ruri-v3-130m) (512 dimensions). Pin the image and model to avoid mixing vectors from different models. On first startup, TEI downloads about 530 MB from Hugging Face to `/data`.

```bash
docker run -d --name tei --restart unless-stopped -p 8080:80 -v tei-data:/data \
  ghcr.io/huggingface/text-embeddings-inference:cpu-1.10.1@sha256:65757d88b73e0a897d63716e4069116e90789b3dd7524dab420133f175e3718f \
  --model-id cl-nagoya/ruri-v3-130m --revision e3114c6ee10dbab8b4b235fbc6dcf9dd4d5ac1a6 --max-batch-tokens 1024 --json-output
```

Offline, mount the retrieved model with `-v <model-dir>:/model:ro`, specify `--model-id /model`, and remove `--revision`. Configure that model's revision in knowledge.

#### Connect from knowledge

In "Global settings" → "Semantic search", enter the TEI URL (e.g., `http://tei.internal:8080`), and save upon successful "Check Connection". No restart is required. For the model above, other items can remain at default values. For a different model, match the name and revision to TEI, and re-evaluate the minimum similarity threshold.

If managing via `.env`, configure the following 4 items and run `docker compose up -d`. Changes from the admin dashboard will be disabled. `api` and `worker` will not start with the URL alone.

- `EMBEDDING_URL`
- `EMBEDDING_MODEL`
- `EMBEDDING_MODEL_REVISION`
- `EMBEDDING_MIN_SIMILARITY` (`0.82` for ruri-v3-130m)

#### Troubleshooting search

- During initial setup and model/revision changes (including reverting to a previous model), `worker` processes all published notes at 50 items per minute. Until completion, the old index remains in the DB, and only full-text search is available.
- If TEI response exceeds 1 second or encounters an error, it falls back to full-text search only, and `semanticSearch` becomes `unavailable`.
- Notes that fail vector generation 5 consecutive times are quarantined. Full-text search remains functional, but automatic retries stop. Check operation status and targets in "Delivery status" (`/admin/deliveries`) → "Semantic search", resolve the cause, and rerun item by item. It is not quarantined during total TEI outages.

<details>
<summary>Model Constraints and CPU/Memory Measurement Results</summary>

`worker` splits published notes into sections and generates vectors using TEI `POST /embed`. In "Recommended" (`GET /search`, `match=hybrid` in MCP `search_notes`), the API similarly vectorizes search terms.

ModernBERT requires TEI v1.7.0 or later. In the setup above, it uses model-specified average pooling. `worker` specifies normalization and tail truncation, sending up to 32 items at a time. `--max-client-batch-size` can remain at default 32.

`--max-batch-tokens 1024` reduces the load from the test run at startup. The default is the model’s limit of 8192 tokens. The following measurements were taken on a four-core CPU (2026-12-19).

| Setting value   | Inference time immediately after startup | Memory usage       |
| --------------- | ---------------------------------------- | ------------------ |
| 16384 (default) | approx. 80 sec                           | 9–11 GB            |
| 4096            | —                                        | 3.2 GB             |
| 2048            | —                                        | 1.5 GB             |
| 1024            | approx. 3 sec                            | max approx. 0.9 GB |

At 1024, memory usage is approx. 0.8 GB after startup, and approx. 0.9 GB even when continuously sending 458 tokens × 4 items across 8 parallel requests. Inference for a single search term had a median of approx. 40 ms, accounting for most of "Recommended" search time, with p95 at approx. 0.6 seconds even with 16 concurrent requests.

Search ignores text beyond the first 1024 tokens. A typical Japanese passage uses about 500 tokens including headings, but the 800-character limit applies only to the body. Long titles or headings can push the end of a passage past the limit, as can characters that use three or four tokens each, such as Hangul, extended kanji, and emoji.

Cosine similarity of 0.9999999 or higher compared to default values and Sentence Transformers with fixed input, as well as search results in "Recommended", have been verified. For steps, refer to "Real Model" in `.claude/skills/verify-knowledge/features/semantic-index.md`.

</details>

### Restrict Destinations

knowledge notifies configured Webhook destinations of changes in the admin dashboard and sends note content and search terms to the semantic search inference server. When a published note or a comment has a line that contains only a URL, knowledge also reads that page. Destinations can be restricted in `.env` as needed. This setting prevents third parties who hijack an admin session from exfiltrating note content externally or sending requests to internal networks.

```bash
OUTBOUND_ALLOWED_HOSTS=search.example.com,tei.internal
```

- Specify hostnames or IP addresses separated by commas. If `https://`, port numbers, or `*` are included, `api` and `worker` will not start. Port numbers are excluded from restriction targets.
- Requests can only be sent to hosts matching specified names exactly. Specifying `example.com` does not permit `search.example.com`.
- An empty list allows all destinations. **Removing the last entry lifts all restrictions.** To block all destinations, specify a single nonexistent hostname such as `none`.
- When handling production data, restricting to only utilized destinations is recommended.
- Hostnames are matched during both configuration and sending. If a host is removed from `.env` (or replaced with `none` if it was the last item) and `docker compose up -d` is executed, sending to already configured destinations also stops. "Webhook" in the admin dashboard displays "Host not permitted by server settings". "Recommended" search falls back to full-text search only, with reasons logged in `worker` logs.
- The host in `EMBEDDING_URL` in `.env` is allowed even if it is missing from the list. The list never restricts SMTP servers or SSO issuers, even when you configure them in the admin dashboard.
- Neither Webhooks nor semantic search follow redirects (3xx), treating them as failed transmissions. When reading linked pages, knowledge follows up to 3 redirects and checks the hostname and address again each time.

If Webhook destinations are not configured, change notifications are not sent. If the semantic search inference server URL is empty, body text and search terms are also not sent.

#### Reading Linked Pages

When you publish a note or post a comment that has lines containing only a URL, `worker` reads those pages and saves their title, description, and image. For each note, it reads up to 30 pages from the body and 100 from all comments, and does not read the same page again for 30 days.

- The linked site learns only the URL, the address of this server, and that knowledge is reading the page. It does not learn the content of the note or comment, or who wrote it. Pages are also read for private notes, so if a URL contains a secret value, that value reaches the site.
- knowledge connects only to ports 80 and 443 on public internet addresses. It does not connect to internal networks or to this server itself.
- To stop knowledge from reading external pages, set “Links to other sites” to “Show as URLs” in the global settings of the admin screen. To stop it from reading only certain sites, enter them in “Sites not shown as cards” on the same page. To limit which sites are read, set `OUTBOUND_ALLOWED_HOSTS`.
- HTTP proxies are not supported. If `worker` cannot connect directly to the internet, pages cannot be read and links are shown as URLs.

### Attachment Settings

#### Displaying Attached HTML

Attached HTML files (such as reports or slides) execute including scripts inside an isolated frame. Scripts cannot access the viewer's session or other notes, but can transmit HTML content and viewer connection sources externally. Loading components (such as charts) from a CDN also reveals the viewer's connection source to the CDN. Refer to `SECURITY.md` for these risks.

To block external communication, add the following setting to `.env` and run `docker compose up -d`.

```bash
HTML_ATTACHMENT_SCRIPTS=false
```

- Script execution and external resource loading are disabled. It has been verified in Chromium that no external connections occur upon opening or clicking HTML. Text, tables, embedded images, and inline styles within HTML display normally.
- Script-rendered charts, buttons, and slide transitions will not function. When opening HTML containing scripts, a message indicating script execution has been stopped appears below the frame. External links are disabled; only intra-page links (`<a href="#…">`) work. HTML can be downloaded and opened locally if trusted.
- Applied from the next time opened, even for HTML attached before configuration. In already open pages, scripts continue running until reloaded.

#### Displaying Word and PowerPoint

`worker` converts attachments to PDF using `gotenberg`. About 1 minute after upload, cover thumbnails appear on cards and become readable in the viewer. No additional setup is required.

The `gotenberg` image is approx. 430 MB on download and approx. 1.5 GB uncompressed. Standby memory usage is approx. 150 MB, with a limit of 2 GB.

- If conversion takes longer than 60 seconds or `gotenberg` stops mid-conversion, the worker moves the file to the back of the queue. After three failures, it stops retrying conversion. Run `docker compose logs worker` to find `変換が途中で切れた（3 回目なので、変換できないファイルにした）` and the attachment ID.
- If causes are unrelated to the file (such as `gotenberg` memory exhaustion), clear the cause and delete failure records using the SQL below. Conversion will be retried within the next minute.

  ```bash
  docker compose exec postgres psql -U knowledge -d knowledge \
    -c 'update attachments set preview_failures = 0' \
    -c 'delete from attachment_previews where cover_storage_key is null'
  ```

- While `gotenberg` is stopped, "Preparing preview" is displayed, and conversion resumes after restart. Files can be downloaded at any time.

#### Reading Attachment Content

`worker` passes attachments one by one to `reader`. File contents become searchable about 1 minute after upload. No additional setup is required.

`reader` uses the same image as `worker`, but keys and configurations are not passed. Do not add environment variables or volumes to `reader` when modifying `compose.yaml`. Standby memory usage is approx. 190 MB, with a limit of 3 GB.

- If `reader` stops during processing, the worker moves the file to the back of the queue. After three failures, it stops retrying text extraction. Run `docker compose logs worker` to find `読んでいる途中で切れた（3 回目なので、読めないファイルにした）` and the attachment ID. If the file was a converted PDF, the worker also marks conversion as failed.
- If causes are unrelated to the file (such as server memory exhaustion), clear the cause and delete failure records using the SQL below. Reading will be retried within the next minute.

  ```bash
  docker compose exec postgres psql -U knowledge -d knowledge \
    -c 'update attachments set content_failures = 0, content_read_at = null where content_read_at is not null and extracted_text is null'
  ```

- Files received while `reader` is stopped are read after restart. Files can be downloaded at any time.
- `reader` shrinks photos wider than 1600 px about 1 minute after upload. Readers of a note then receive the smaller version. Photos that cannot be shrunk are sent as they are. To delete failure records, use the SQL in "Displaying Word and PowerPoint".

[Back to Table of Contents](#table-of-contents)

## Operation and Maintenance

### Monitoring

Run Prometheus and Grafana in `monitoring/` on a separate machine so notifications arrive even during server outages. [Existing monitoring tools](#using-other-monitoring-tools) can also be used.

Prometheus fetches and saves from `/metrics`, eliminating the need to open an unauthenticated receiving port. Grafana displays charts and notifies `ALERT_EMAILS` when anomalies are detected and recovered. Conditions can be modified in `monitoring/grafana/provisioning/alerting/knowledge.yaml`.

| Notification                                            | Condition                                                                                           |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| [knowledge unavailable](#availability-alerts)           | `/api/v1/health/ready` does not return 200 for 2 minutes                                            |
| Cannot read knowledge metrics                           | Metrics cannot be collected for 10 minutes                                                          |
| [API failures persisting](#viewing-logs)                | More than five HTTP 5xx responses in 10 minutes                                                     |
| [AI agent operation failures persisting](#viewing-logs) | More than five unexpected MCP tool failures in 10 minutes                                           |
| Running out of disk space                               | Usage exceeds 85%                                                                                   |
| [Certificate expiring soon](#changing-certificates)     | Remaining validity drops below 14 days                                                              |
| Undelivered events exist                                | An event that updates search results or feeds remains quarantined                                   |
| Job failures persisting                                 | Same job fails 3+ times in 1 hour                                                                   |
| Cannot send notification emails                         | Failure to send to SMTP server 3+ times in 10 minutes persists for 10 minutes                       |
| [Backup missing](#backup)                               | More than 30 hours passed since last backup, or never taken                                         |
| [Increased login failures](#login-alerts)               | Incorrect codes, post-suspension attempts, or invalid link login rejections exceed 20 in 10 minutes |
| [Logged in with one-time link](#login-alerts)           | Someone logged in using a [link issued on the server](#logging-in-without-email)                    |

#### Configure Prometheus and Grafana

1. Run `openssl rand -hex 32` on the knowledge server and set the output to `<token>`. Configure the following 3 lines in `.env`, and run `docker compose up -d`.

   ```bash
   COMPOSE_PROFILES=monitoring
   OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
   METRICS_TOKEN=<token>
   ```

   Metrics can only be fetched from `https://<SITE_ADDRESS>/metrics` when `METRICS_TOKEN` is supplied. No new port needs to be opened. Metrics include only counts and durations; users, notes, and search terms are excluded.

   `otel-collector` accesses files readable by all users on the server to check disk usage. If `.env` and `certs/` are world-readable, restrict permissions with `chmod 600 .env` and `chmod 700 certs`.

2. Copy only `monitoring/` from distribution files to the monitoring machine, and prepare configuration files.

   ```bash
   cd monitoring
   install -m 600 .env.example .env
   mkdir -p ca
   ```

   Edit `.env` and set `METRICS_TOKEN` to the same value as step 1. If a private CA issued the knowledge certificate, save that CA's certificate to `ca/ca.pem`. When ready, start Prometheus and Grafana with `docker compose up -d`.

3. Open `http://<monitoring-host>:3001/` in a browser, replacing `<monitoring-host>` with the monitoring machine's hostname. Log in with `admin` as username and the value of `GRAFANA_ADMIN_PASSWORD` as password. Verify that "Is currently available" under "knowledge status" shows "✓ Available".
4. To test notifications, run `docker compose stop worker` on the knowledge server to stop job processing. When an email arrives after approx. 10 minutes, resume job processing with `docker compose start worker`.

Because Grafana is accessed via HTTP, restrict connection sources to the internal network. Metrics retention period is 90 days.

#### Using Other Monitoring Tools

When using existing monitoring tools, preparing `monitoring/` is unnecessary. Access the following URL at 1-minute intervals and configure alerts if non-200 HTTP status or no response within 10 seconds persists 2–3 times. Login is not required.

```
https://<SITE_ADDRESS>/api/v1/health/ready
```

`/api/v1/health` checks only API process status. It returns 200 even if DB is down, so do not use it for monitoring.

Tools supporting OpenTelemetry can directly receive metrics from `api` and `worker`. Specify the tool's OTLP (HTTP) destination in `OTEL_EXPORTER_OTLP_ENDPOINT`.

### Showing a Maintenance Page

Before stopping services for maintenance, create `maintenance/on.txt`. While the file exists, every URL opened in a browser shows "メンテナンス中です" (under maintenance) in Japanese and English. To add details such as the expected end time, write them in the file and they appear on the page as is. This is optional.

```bash
touch maintenance/on.txt  # To add a message: echo 'Expected to finish around 6:00.' > maintenance/on.txt
docker compose stop web api worker
```

**Do not stop `caddy`.** It serves the page, so nothing is shown if you stop every service with `docker compose stop` or `docker compose down`. If you have already stopped everything, start only `caddy` with `docker compose up -d --no-deps caddy`.

When the work is done, start the services. Check with `docker compose ps -a` that `api` and `web` are `healthy`, then delete the file. You do not need to restart `caddy`.

```bash
docker compose up -d
docker compose ps -a
rm maintenance/on.txt
```

- While the file exists, nobody can use knowledge, including admins, even if the services are running. The API and MCP return 503.
- `/api/v1/health/ready` also returns 503, so monitoring sends an alert that knowledge is unavailable. To mute alerts during the work, first set a time range under "Silences" in Grafana.
- If `web` stops without the file in place, the page says "ただいま利用できません" (temporarily unavailable) instead.
- Tell users about planned maintenance in advance under "Global settings" → "Announcement" in the admin screen.

### Updating to a New Version

Check GitHub Releases for changes first. **If the PostgreSQL major version changes, follow the [PostgreSQL upgrade procedure](#when-the-postgresql-major-version-changes) instead of the normal update steps.**

After the update, knowledge records the note version when you add or review a bookmark. Existing bookmarks remain, but their original version appears as unknown. The system does not infer versions from timestamps.

Whether performing a normal update or updating with a PostgreSQL major version change, replace `<version>` in `knowledge-<version>.tar.gz` with the target version number.

Take a backup and extract the new distribution files, overwriting the same location. `.env`, `certs/`, and `ca/` remain intact, while `compose.yaml` and `Caddyfile` are overwritten. Compose modifications should be written in `compose.override.yaml`.

```bash
cd /opt/knowledge
./backup.sh /backup/knowledge
tar -xzf knowledge-<version>.tar.gz -C . --strip-components=1
```

Compare the new `.env.example` with current `.env` to check for added settings. Pull new images and apply updates while keeping services running. Re-reading configuration files like `Caddyfile` requires a final restart.

When updating from v0.2.0 or earlier, if you added services or published ports in `compose.override.yaml`, specify `networks` before the next step. The network that connects the services has changed, and services without this setting can no longer communicate with knowledge.

- For services that communicate with knowledge, specify `networks: [inside]`.
- For services that also communicate with external networks, and for services where you added `ports`, specify `networks: [inside, outside]`.

```bash
docker compose pull
docker compose up -d
docker compose restart caddy gotenberg otel-collector  # Reload Caddyfile and other configuration files
```

During shutdown, `api` waits up to 30 seconds for in-flight requests to finish. `worker` waits up to 60 seconds for one running job to finish. Once `migrate` updates the database, both services start with the new images.

Verify that the new version appears at the very bottom of the admin dashboard (`/admin`). Notifications of new releases are not sent from knowledge. To receive via email, select "Watch" → "Custom" → "Releases" on the GitHub repository.

On the monitoring machine, extract `monitoring/` from distribution files overwriting the same location, then run `docker compose pull` followed by `docker compose up -d --force-recreate`. Restarting updates alert conditions and chart settings while retaining collected metrics.

#### Removing Unused Images

Previous images remain on disk after updates. Remove them after confirming normal operation on the new version.

**The following command deletes every image on the server that no container uses.** This includes images for other services if you have stopped and removed their containers. Database and attachment volumes remain intact.

```bash
docker image prune -a
```

Distribution files specify images by digest. Because these images do not qualify as Docker `dangling` images even when unused, omitting `-a` will not delete them. Re-pull images if reverting to a previous version.

#### When the PostgreSQL Major Version Changes

When the major version changes (such as updating from PostgreSQL 17 to 18), new PostgreSQL cannot read existing data files and will not start simply by updating images. Dump data on the pre-update PostgreSQL and restore to a new volume.

**This procedure deletes existing volumes. First verify that you can [restore from a backup](#restore-from-a-backup) on another machine.** From the time you stop writes until the upgrade finishes, knowledge is unavailable. The backup taken here is unencrypted because you will restore it immediately.

```bash
cd /opt/knowledge
docker compose stop web api worker
backup="$(PLAINTEXT=1 ./backup.sh /backup/knowledge)"
ls -lh "$backup"
```

Verify both `db.dump` and `objects.tar` exist and both sizes are greater than 0. If conditions are not met, abort work and resume services with `docker compose up -d`. If no issues, continue in the same shell where `backup` variable is set.

```bash
docker compose rm -sf postgres
docker volume rm knowledge_postgres-data  # Delete pre-update DB
tar -xzf knowledge-<version>.tar.gz -C . --strip-components=1
docker compose pull
docker compose up -d --wait postgres  # Create empty DB in new PostgreSQL
docker compose exec -T postgres pg_restore -U knowledge -d knowledge --no-owner --no-privileges --exclude-schema=pgboss --exit-on-error < "$backup/db.dump"
docker compose up -d
docker compose restart caddy gotenberg otel-collector
./record-backup.sh  # Record backup as taken to prevent missing backup notifications
```

Because data immediately after shutdown is restored, invalidating sessions or tokens is unnecessary, so `restore.sh` is not used. After verifying operation, delete unencrypted `$backup` or retake an encrypted backup.

When reverting to a previous version, similarly extract previous distribution files, delete and recreate volumes, and restore pre-update backups. For settings to fix before startup, see [Reverting to a Previous Version](#reverting-to-a-previous-version).

#### Reverting to a Previous Version

Overwrite and extract previous distribution files, and compare that version's `.env.example` with current `.env`. Restore deleted settings before startup if any exist. For example, versions prior to separating storage admin keys require `S3_ACCESS_KEY_ID=knowledge`. Startup fails if configuration is insufficient.

When reverting to v0.2.0 or earlier, remove `inside` and `outside` from `compose.override.yaml` before startup. The previous `compose.yaml` does not have these networks, and startup fails if they are still specified.

Run `docker compose up -d` followed by `docker compose restart caddy gotenberg otel-collector`. The database retains the updated schema. If the previous version cannot use this schema, leave the old release files in place and [restore from the pre-update backup](#restore-from-a-backup). **You will lose all data written since the update.**

### Changing Certificates

Replace `certs/cert.pem` and `certs/key.pem` with new certificates and private keys. Include intermediate certificates following the server certificate in `certs/cert.pem`. First verify Caddy can read the certificate and key.

```bash
docker compose exec caddy caddy validate --config /etc/caddy/Caddyfile
```

If `Valid configuration` is not displayed, Caddy will fail to start; review certificates and keys without restarting. Upon successful verification, restart Caddy and confirm the new expiration date is displayed. Connections fail for a few seconds during restart. Running only `docker compose up -d` continues using old certificates.

```bash
docker compose restart caddy
echo | openssl s_client -connect <SITE_ADDRESS>:443 -servername <SITE_ADDRESS> 2>/dev/null | openssl x509 -noout -enddate
```

If adding or overwriting private CA certificates in `ca/ca.pem`, run `docker compose restart api worker`. If updating `monitoring/ca/` on the monitoring machine, run `docker compose restart` on that machine.

### Changing Passwords or Keys

**In case of suspected leak or change in management staff, change corresponding passwords or keys. For `POSTGRES_PASSWORD` and `SETTINGS_SECRET`, complete preparations in the table below before editing `.env`.**

| Setting Item                                         | Required Work Outside `.env` Editing                                                                                                 |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `POSTGRES_PASSWORD`                                  | Change DB password beforehand using command below. `.env` values are reflected in DB only on first startup                           |
| `API_DB_PASSWORD`, `WORKER_DB_PASSWORD`              | None                                                                                                                                 |
| `S3_ADMIN_SECRET_ACCESS_KEY`, `S3_SECRET_ACCESS_KEY` | None                                                                                                                                 |
| `WEB_READER_SECRET`                                  | None                                                                                                                                 |
| `METRICS_TOKEN`                                      | Set same value in `monitoring/.env` on monitoring machine and run `docker compose up -d --force-recreate` on that machine            |
| `SETTINGS_SECRET`                                    | Log in as admin beforehand, and reconfigure saved credentials after restart. See below for details                                   |
| `SMTP_URL`, `OIDC_CLIENT_SECRET`                     | Use reissued values from SMTP server or ID provider. If set via admin dashboard, re-enter in admin dashboard without changing `.env` |

Generate new keys or passwords with `openssl rand -hex 32`. Editing `.env` and running `docker compose up -d` restarts only services using changed values. Service may be unavailable for approx. 1 minute during restart. Update separately stored copies of `.env` as well.

When changing `POSTGRES_PASSWORD`, run the following command before editing `.env` and enter the new password twice. Do not use `alter user`, as writing directly in SQL may leave passwords in logs or statistics.

```bash
docker compose exec postgres psql -U knowledge -c '\password'
```

After changing `SETTINGS_SECRET`, re-enter SMTP password and SSO client secret in the admin dashboard after restart. For Webhooks, click "Rotate secret" for each destination and set new values in receiving systems. Email sending, SSO login, and Webhook delivery remain stopped until reconfigured. If unable to enter the admin dashboard, use a [link issued on the server](#logging-in-without-email).

If an API token leaks, ask the user who created it to revoke it in **Connect AI (MCP)**. If they can’t, select **Revoke access** for that user in the admin dashboard. This immediately ends all their sessions and revokes all their tokens.

If stopping account use during investigation, revoke sessions and tokens before disabling user. Simply disabling a user allows previous tokens to be reused when re-enabled.

[Back to Table of Contents](#table-of-contents)

## Data Backup and Restoration

DB is stored in `postgres-data` volume and attachments in `object-data` volume. Storage accounts (`storage-accounts`) are recreated upon every startup, so backups are unnecessary.

`docker compose down` preserves volumes. **Never run `docker compose down -v` in production. It deletes all your data.**

### Backup

Run `backup.sh` once daily via cron or similar. DB (`db.dump`) and attachments (`objects.tar`) can be dumped to timestamped destination directories (e.g., `20270101-030000`) while remaining operational.

```bash
# Crontab example (takes daily at 03:00, deletes items older than 14 days)
0 3 * * * /opt/knowledge/backup.sh /backup/knowledge 14
```

- Store backups on a separate machine or disk in case of disk failure. They contain private notes, so [encrypt them](#encrypting-backups) and limit who can read them.
- Leave copies that server admins cannot tamper with or delete to prepare for server breaches. Obtain from another admin's machine or copy to destinations undeletable for a set period (WORM, etc.).
- Save full data every time, and delete portions exceeding specified days after success. Omitting days disables deletion.
- Because usage records prior to deletion remain, set backup retention days shorter than the retention period of those records.
- Icons changed during capture may revert to initials after restoration.
- On failure, incomplete portions are deleted and exit code becomes non-zero. Persistent failures send emails from [monitoring](#monitoring). If unconfigured, enable cron failure notifications.
- When using methods other than `backup.sh`, run `./record-backup.sh` after success. Omitting it leads to persistent uncollected notifications.
- `.env`, `certs/`, `ca/`, and `backup-key.asc` are excluded. Store separately in password managers as they contain secrets.

#### Encrypting Backups

Placing public key `backup-key.asc` in the same directory as `backup.sh` creates encrypted `db.dump.gpg` and `objects.tar.gpg`. Private keys for decryption do not need to be placed on the server. Even if backups leak from servers or storage, content cannot be read without private keys.

Create keys using GnuPG 2.2 or higher on the admin's local machine. Copy only public keys to the server.

```bash
gpg --quick-generate-key 'knowledge backup' default default never   # Determine passphrase
gpg --armor --export 'knowledge backup' > backup-key.asc            # Place in server's /opt/knowledge/
gpg --armor --export-secret-keys 'knowledge backup' > backup-secret.asc
```

Store `backup-secret.asc` and its passphrase separately from the server and backup storage, for example in a password manager accessible to at least two people. **If you lose either the private key or the passphrase, you cannot decrypt the backups.** Keep old private keys as long as any backups still use them.

### Restore from a backup

`restore.sh` replaces the current database with the one from the backup. It restores attachments in the backup without deleting any others.

Steps are identical when restoring to a new server. Place `.env`, `certs/`, `ca/`, and `backup-key.asc` beforehand. Forgetting `backup-key.asc` leaves future backups unencrypted. knowledge uses the same version as backup time or newer.

Decrypt encrypted backups on local machines holding private keys, then transfer `db.dump` and `objects.tar` to the server. Do not place private keys on the server. Delete decrypted files after restoration finishes.

```bash
umask 077    # Includes private notes, so ensure only you can read
for name in db.dump objects.tar; do gpg --output "$name" --decrypt "$name.gpg"; done
```

Run following commands on server. Specify directory of backup to restore in arguments.

```bash
cd /opt/knowledge
./restore.sh /backup/knowledge/20270101-030000
```

`restore.sh` stops `web`, `api`, and `worker`, restores to a new DB, and swaps with current DB. To tell users about the work in the meantime, [show the maintenance page](#showing-a-maintenance-page) first.

- **On failure:** Original DB and restored attachments remain. To abort restoration, resume as-is with `docker compose up -d`. If you created `maintenance/on.txt`, delete it after startup.
- **On completion:** Record outputs of processing details, item counts, restoration timestamp, and elapsed time in incident logs. The 3 services remain stopped for verification.

Adjust data before swapping to prevent revoked credentials or cancelled permissions from reverting. Results vary depending on whether comparison with pre-restoration DB is possible.

| Item                                                                                                         | Original database available for comparison (same server)                                                         | Comparison unavailable (e.g., new server)            |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Sessions and API tokens                                                                                      | All revoked                                                                                                      | All revoked                                          |
| Pending notifications and this week’s digest                                                                 | Pending notifications are discarded. Only users who have not yet received the digest get it.                     | Neither is sent                                      |
| Draft reviews requested from other people                                                                    | All cancelled. Suggestions already returned are kept                                                             | All cancelled. Suggestions already returned are kept |
| Disabled accounts and revoked admin rights                                                                   | Accounts remain disabled and revoked rights stay revoked                                                         | Revert to the backup state                           |
| SSO accounts unlinked by **Revoke access**                                                                   | Remain unlinked                                                                                                  | Revert to the backup state                           |
| Notes and books deleted or made less visible                                                                 | Made private. Owners can republish them as needed.                                                               | Revert to the backup state                           |
| Removed co-editors                                                                                           | Remain removed                                                                                                   | Revert to the backup state                           |
| Login, email, SSO, semantic search, usage record settings, and email templates configured in admin dashboard | Maintains settings right before restoration                                                                      | Reverts to settings at backup time                   |
| Profile email addresses                                                                                      | Public only if public in both databases                                                                          | Visible only to the user and admins                  |
| Cards for links to external sites                                                                            | Stay off if they were off just before restoration                                                                | Turned off. Turn on in **Global settings**           |
| Sites not shown as cards                                                                                     | Maintains settings right before restoration                                                                      | Reverts to settings at backup time                   |
| Webhooks                                                                                                     | Keep the settings in effect just before restoration. Delete webhooks whose creators are missing from the backup. | Delete all webhooks                                  |
| Audit log                                                                                                    | Appends pre-restoration DB records                                                                               | Only records up to backup time remain                |

Changes that expanded visibility after the backup do not carry over. In both cases, deleted comments and ownership of transferred notes revert to the backup state. Repeat the transfers in the admin dashboard. If no active admins remain, users listed in `ADMIN_EMAILS` in the current `.env` become admins when they log in.

**If permissions or visibility settings revert to their backup values, restrict access to administrators before startup.** Use a firewall or similar controls. Run `docker compose up -d`, and delete `maintenance/on.txt` if you created it. While it exists, administrators cannot open knowledge either. Then check the following and correct any issues before reopening access.

1. Disable accounts for anyone who left or stopped using the service after the backup.
2. Check that former administrators no longer have administrator privileges.
3. In "Global settings," check whether the domains allowed for login, the destinations for email, SSO, and semantic search, and the usage record retention settings match your current operations.
4. Ask anyone who restricted access to their notes after the backup to check who can see them now.
5. If you used **Revoke access** for anyone after the backup, use it again.

Once verification is complete, resume service. If the service is still stopped, start it with the following command. If `maintenance/on.txt` still exists, delete it after startup.

```bash
docker compose up -d
```

- Open a note and verify that the text and images are displayed.
- In **Global settings** → **General**, check who can see email addresses in profiles. All signed-in users can see them only if both databases allowed it.
- If an external system keeps a copy of notes via `GET /changes`, discard its saved `cursor` and sync from the beginning. Sequence numbers also roll back, so reusing the cursor can skip changes made after the restore.
- The original database remains available as `knowledge_before_<timestamp>`. The `<timestamp>` is the restore date and time (e.g., `20270101_030000`). You can recover notes written after the backup from this database. It also contains private notes, so delete it when you no longer need it. Before running the command below, replace the database name with the one `restore.sh` printed next to `戻す前の DB`.

  ```bash
  docker compose exec postgres dropdb -U knowledge knowledge_before_<timestamp>
  ```

#### Restoring again from a different backup

Compare against the database from **before the first restore**. Using the restored database instead can make notes created between the two backups appear deleted, so they become private. Replace `knowledge_before_<timestamp>` below with the name `restore.sh` printed next to `戻す前の DB` during the first restore.

```bash
./restore.sh /backup/knowledge/20270103-030000 knowledge_before_<timestamp>
```

If users resumed work after the first restore, the second restore will lose any subsequent account deactivations, administrator removals, visibility changes, and settings updates. Review the audit log in the database saved just before the second restore and reapply those changes before reopening access.

#### If you can’t compare databases

If the original database is unreadable or a version mismatch stops the restore with `安全な状態にできなかった`, specify `none` to skip comparison. See the column for unavailable comparisons in the [restoration results table](#restore-from-a-backup). Complete all five checks above before reopening access.

```bash
./restore.sh /backup/knowledge/20270101-030000 none
```

**Also specify `none` if you suspect a server compromise.** Importing settings or webhooks from a tampered database could send data to destinations controlled by an attacker.

Preserve the original server for investigation. On a new server, restore a backup taken before the compromise and protected by separate access controls. Change all [passwords and keys](#changing-passwords-or-keys) in `.env`.

#### Testing a restore

Test the restore on a separate machine before launch and roughly every six months afterward. Pull the images with `docker compose pull`, then disconnect the machine from external networks to prevent email and webhook deliveries to real users.

Record the recovery point (`戻した時点`) and elapsed time (`かかった時間`) reported by `restore.sh`. Check that the potential data loss and downtime are acceptable. To delete the restored data, run `docker compose down -v` **only on the test machine**.

[Back to Table of Contents](#table-of-contents)

## Troubleshooting

- [The site won’t load](#investigating-issues)
- [Availability alert](#availability-alerts)
- [Slow responses](#slow-responses)
- [Failed login or administrator link alert](#login-alerts)
- [SSO login fails](#sso-login-failures) / [Cannot access the admin dashboard](#logging-in-without-email)
- [Missing attachment data](#missing-attachment-data)

### Investigating issues

Check the container status, public URL response, and API logs for the last 10 minutes.

```bash
docker compose ps
curl -sS -m 10 -w '\n%{http_code}\n' https://<SITE_ADDRESS>/api/v1/health/ready
docker compose logs --since 10m --no-log-prefix api | grep 'を使えない'
```

| Symptom or log value                           | Location to check and action                                                                                                                                                                                     |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No response or certificate error appears       | Check logs with `docker compose logs --since 10m caddy`, and check certificate expiration with `openssl x509 -enddate -noout -in certs/cert.pem`                                                                 |
| 502                                            | `web` is not running. "Currently unavailable" is displayed in the browser. Investigate the cause with `docker compose logs --since 10m web`                                                                      |
| 500 with response body `Internal Server Error` | `web` cannot connect to `api`. Check `docker compose logs --since 10m migrate api`                                                                                                                               |
| `part` is `database`                           | Check DB logs and disk free space with `docker compose logs --since 10m postgres` and `df -h`                                                                                                                    |
| `part` is `storage`                            | Check storage logs and disk free space with `docker compose logs --since 10m versitygw` and `df -h`                                                                                                              |
| `part` is `processing` (job processing)        | Look for `ジョブ … が失敗した` in `docker compose logs --since 10m worker`. If stopped, run `docker compose restart worker`                                                                                      |
| `part` is `events` (event delivery)            | Check `docker compose logs --since 10m worker` and `/admin/deliveries` in the admin screen. If right after publishing a large number of notes at once, wait a while and check if the unprocessed count decreases |
| 200, but some users or pages still see errors  | Search for `digest` or `x-request-id` as described in [Viewing logs](#viewing-logs)                                                                                                                              |

If restarting doesn’t help, save the logs before trying again.

### Availability alerts

`/api/v1/health/ready` (`caddy` -> `web` -> `api`) returns 503 in any of the following cases:

- DB or storage cannot be read.
- No jobs have run in the last five minutes.
- Search or feed updates are more than five minutes behind.

The response does not include the cause. Search for `{part} を使えない` in the API logs following the steps in [Investigating issues](#investigating-issues), and check the corresponding row (`database`, `storage`, `processing`, `events`) in the table.

### Slow responses

Target response times are a median of 200 ms for screens and APIs, and a 95th percentile of 500 ms for "Recommended" searches with semantic search enabled. Semantic search is expected to stay within this target for up to about 10,000 notes.

Aggregate count, median response time (ms), and max response time by HTTP method and route, and investigate in descending order of median value.

```bash
docker compose logs --since 1h --no-log-prefix api \
  | jq -R 'fromjson? | select(.logger == "api.request") | .properties' \
  | jq -r -s 'group_by(.method + .route) | map(sort_by(.ms) | [.[0].method, .[0].route, length, .[length / 2 | floor].ms, .[-1].ms])
      | sort_by(-.[3])[:20][] | @tsv'
```

Next, investigate SQL queries with long execution times. Display in descending order of total execution time since the last statistics reset. `create extension` changes nothing on second and subsequent executions.

```bash
docker compose exec -T postgres psql -U knowledge <<'SQL'
create extension if not exists pg_stat_statements;
select calls, round(mean_exec_time) as mean_ms, round(max_exec_time) as max_ms,
       round(total_exec_time / 1000) as total_s, left(regexp_replace(query, '\s+', ' ', 'g'), 160) as query
from pg_stat_statements
where dbid = (select oid from pg_database where datname = current_database())
order by total_exec_time desc limit 20;
SQL
```

To measure only post-fix values, have users resume service after resetting statistics with `select pg_stat_statements_reset();`. Currently executing SQL queries can be checked with `select pid, now() - query_start as elapsed, left(query, 160) from pg_stat_activity where state = 'active' and pid <> pg_backend_pid() order by elapsed desc;`.

### Login alerts

Alerts omit usernames. Open **Audit log** in the admin dashboard to identify the affected accounts.

1. Start 24 hours before the alert. “Paused logins” identifies the account targeted by failed attempts. “Logged in with a link issued on the server” identifies the user of a link. Each suspension generates just one entry when it starts.

   If neither entry appears, someone may be trying an unregistered address or making a few attempts across many accounts. The audit log omits normal logins, so a lack of entries doesn’t rule out unauthorized access. Use the command below to find users who logged in around the time of the alert and follow step 2.

   ```bash
   docker compose exec postgres psql -U knowledge -d knowledge -c "select u.handle, i.provider, i.last_login_at from user_identities i join users u on u.id = i.user_id where i.last_login_at > now() - interval '1 day' order by 3 desc"
   ```

2. Look for “Linked an SSO account”, “Issued the API token”, and “Exported all public notes” in the user’s audit log. Contact the user through a channel other than email to confirm the activity.
3. If the user doesn’t recognize the activity, find them in the admin user list and select **Revoke access** to revoke all logins and tokens. Select **Disable** until the user has secured their email and identity provider accounts, which may also be compromised.
4. If the user doesn’t recognize a link login, check who can run `docker compose` on the server and whether any [passwords or keys](#changing-passwords-or-keys) leaked. Issuing a link requires permission to run commands on the server.

Code-based login stays suspended for 24 hours from the first incorrect entry. Users who need immediate access can log in via SSO. Administrators can also use a one-time link.

Even if monitoring is not configured, suspensions and logins via links remain in the audit log.

### SSO login failures

Run `docker compose logs api` and look for the following messages in `api.sso` entries.

- `SSO のログインを始められなかった` — check whether the API container can connect to the ID provider and whether the issuer URL is correct under "Check connection" in the admin screen. If using a certificate issued by a private CA, place `ca/ca.pem` and run `docker compose restart api worker`.
- `SSO の戻りを確かめられなかった` — check whether the client ID and secret are correct and not expired.
- `ID プロバイダーが、いま本人を確かめたと知らせなかった` — either `auth_time` required for identity verification is not included in the ID token, or the authentication time is old. Complete step 2 of [Setting up multi-factor authentication](#requiring-multi-factor-authentication-for-administrators), and check the server clock as well.
- `SSO で確かめた人をログインさせられなかった` — check the DB and email sending for the confirmation code. If approval is required for the first time, also check email sending for the approval notification.
- `SSO で届いたメールアドレスを使えないので断った` — check `hasEmail`. If `false`, the address was not received. If `true` and `emailVerified` is `null`, set "Email addresses to accept" according to [SSO configuration conditions](#sso).

### Missing attachment data

If `docker compose logs worker` reports `添付ファイル（ID）の本体がストレージにない`, the database lists an attachment that is missing from `versitygw`. Users cannot view or download it.

After the third failure (about two minutes after the first), the worker marks the file as unreadable and stops logging this message. For Word and PowerPoint files, it also marks preview conversion as failed.

Restore the file from `objects.tar` and clear the failure records with the SQL below. The worker retries reading and converting the file within a minute.

```bash
docker compose exec postgres psql -U knowledge -d knowledge \
  -c 'update attachments set content_failures = 0, content_read_at = null where content_read_at is not null and extracted_text is null' \
  -c 'update attachments set preview_failures = 0' \
  -c 'delete from attachment_previews where cover_storage_key is null'
```

### Viewing logs

Each service writes one JSON object per log entry. Warnings and errors go to standard error and other entries to standard output.

```bash
docker compose logs -f api worker web
```

The `x-logging` settings in `compose.yaml` keep up to five 50 MB files per service, deleting the oldest first. **Recreating containers erases their logs.** During an investigation, save them first with `docker compose logs --no-color > logs.txt`.

`api` and `worker` do not record note text, search terms, SQL arguments for DB errors, or recipients for email sending errors. PostgreSQL also does not record contents of error lines.

- If there is an error number on screen: Search for the number (`digest`) with `docker compose logs web`. The same cause gets the same number. Distinguish from Next.js multi-line output and view the JSON line where `logger` is `web.request`.
- If there is no number: Have the user check the response header `x-request-id` of the failed request in browser developer tools "Network". Replace `<request-id>` below with that value. The same ID remains in `api.request` and related logs per request.

```bash
docker compose logs --no-log-prefix api | grep -F -- '<request-id>'
# Requests with HTTP status in the 500s
docker compose logs --no-log-prefix api | jq -c -R 'fromjson? | select(.properties.status >= 500)'
# Failed MCP tool calls (the HTTP status is 200; outcome is the error code)
docker compose logs --no-log-prefix api | jq -c -R 'fromjson? | select(.properties.tool and .properties.outcome != "OK")'
# Requests with response time exceeding 1 second
docker compose logs --no-log-prefix api | jq -c -R 'fromjson? | select(.properties.ms > 1000)'
```

[Back to Table of Contents](#table-of-contents)

## Service Architecture

| Service          | Role                                                                                                                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `caddy`          | Accepts HTTPS connections. Forwards `/mcp` and attachment uploads to `api`, `/metrics` to `otel-collector` if monitoring is enabled, and all others to `web`. Also shows the page for maintenance and downtime |
| `web`            | Renders pages with Next.js and forwards browser requests for `/api/v1` and `/files` to `api`                                                                                                                   |
| `api`            | Provides REST API and MCP                                                                                                                                                                                      |
| `worker`         | Segments note edit history by version. Creates search indexes and embedding vectors for semantic search, updates feeds, aggregates data, and deletes unneeded data                                             |
| `migrate`        | Updates the database schema at startup, creates database users for `api` and `worker`, then exits                                                                                                              |
| `postgres`       | Manages data with PostgreSQL. Uses pg_bigm and pgvector as extensions                                                                                                                                          |
| `versitygw`      | Stores attachments in S3-compatible storage                                                                                                                                                                    |
| `gotenberg`      | Converts Word and PowerPoint attachments into preview PDFs using LibreOffice                                                                                                                                   |
| `reader`         | Extracts text for search from PDF, Word, PowerPoint, HTML, and text attachments, and extracts cover pages from PDFs, and shrinks wide photos                                                                   |
| `otel-collector` | Collects metrics when monitoring is enabled and provides them to Prometheus                                                                                                                                    |
| `create-bucket`  | Creates storage accounts and buckets used by `api` and `worker`, then exits                                                                                                                                    |

`api` and `worker` start after `migrate` and `create-bucket` exit normally. Only `worker` can connect to `gotenberg` and `reader`, and only `api`, `worker`, and `caddy` can connect to `otel-collector`. These connection destinations cannot access external networks.

Only `api`, `worker`, and `caddy` can access external networks. The others, such as `web`, `postgres`, and `versitygw`, join only the `inside` network that connects the services. To add a service in `compose.override.yaml` that communicates with the knowledge services, specify `networks: [inside]`. Add `outside` as well if it needs external access.

[Back to Table of Contents](#table-of-contents)
