# ARB R4C-0321 — Architecture Concerns: decision records

Real-Time Weight Monitoring System (AutoWeightCheckHUB). Responses to the ARB *Architecture Concerns* sheet, recorded 2026-12-04. Target State diagram: [c4-target-state.png](c4-target-state.png) ([.svg](c4-target-state.svg), Mermaid source [.mmd](c4-target-state.mmd)). Deployment and operations steps: [../SECURITY.md](../SECURITY.md).

## ADR-001 — Entra ID authentication, role enforcement, HTTPS/TLS and updated C4 Target State (ACR-001)

- **Concern category:** Security Architecture
- **Decision date:** 2026-12-04

### Concern(s) addressed

Status: implemented in the AutoWeightCheckHUB code; go-live pending Entra ID app registration and the server certificate.  
1. C4 Target State updated (docs/architecture/c4-target-state.png): Entra ID sign-in, role enforcement in the backend, HTTPS/TLS 1.2+, backend reachable only through the frontend, encrypted SQL connections, OT segmentation.  
2. Authentication: Microsoft Entra ID sign-in (OIDC Authorization Code + PKCE) is required for every page and API. The ID token signature (JWKS), issuer, audience, tenant, expiry and nonce are validated; the session is a signed HttpOnly / Secure / SameSite cookie (12 h).  
3. Authorization: Entra App roles AutoWeight.Viewer / Operator / Supervisor / Admin are enforced in the backend on every request (deny by default; a user without a role gets 403). Editing closed documents requires Supervisor (the client-side password was removed). Every change is audit-logged with the user's UPN.  
4. HTTPS: minimum TLS 1.2 (a TLS 1.1 handshake is rejected in testing), HSTS, HTTP port 3000 redirects to HTTPS; certificate issued by the Thai Union internal CA.

### Options considered

A. Entra ID (OIDC) built into the existing Node.js web frontend + role checks in the backend (no new product, no new library).  
B. Authenticating reverse proxy in front of the app (IIS / Entra Application Proxy): extra infrastructure, and roles are still not enforced in the backend.  
C. Local user accounts in SQL Server: rejected (no SSO/MFA, adds another credential store).  
TLS: (i) HTTPS in Node.js with a corporate CA certificate; (ii) TLS termination at an IIS/nginx reverse proxy (also supported via TRUST_PROXY).

### Decision

Option A with TLS option (i).  
Production runs only with AUTH_MODE=entra and HTTPS (TLS 1.2+). AUTH_MODE=off is limited to test environments and logs a warning.  
Go-live prerequisites: Entra app registration and app-role assignment (IAM team), server certificate from the internal CA, and UAT of sign-in and the role matrix (docs/SECURITY.md) signed off by the business owner.

## ADR-002 — Encrypted SQL Server connections; unencrypted scale protocol (TCP 1052) (ACR-002)

- **Concern category:** Security Architecture
- **Decision date:** 2026-12-04

### Concern(s) addressed

1. SQL Server: both connections (AUTO_WEIGHT read/write, WGTCHR read-only) now default to Encrypt=true and TrustServerCertificate=false with TLS 1.2 minimum; strict mode (TDS 8.0), certificate host name and an internal CA file are supported. A warning is logged at start-up if encryption or certificate validation is turned off. DBA to install a CA-issued certificate on both SQL instances (Force Encryption).  
2. Weighing scales (TCP 1052): plain ASCII stream with no TLS option on the device (to be confirmed by the vendor). Compensating controls: devices stay on the isolated plant OT VLAN; the OT firewall/ACL allows only the application server to the scale IPs on TCP 1052; Windows Firewall allow-list for device traffic (deploy/windows-firewall.ps1); read-only data flow (no commands are sent to devices), strict input parsing and disconnection alarms; the data is non-personal weight values.  
3. Yamato checkweighers (OPC UA, TCP 4880): same controls; OPC UA SignAndEncrypt (Basic256Sha256) can be switched on by configuration where the firmware supports it.  
4. A security exception for the unencrypted device protocols will be submitted with these controls.

### Options considered

SQL: (a) Encrypt + certificate validation with a CA-issued SQL certificate; (b) Encrypt with TrustServerCertificate=true: rejected (man-in-the-middle risk); (c) IPsec between hosts: not required.  
Devices: (a) TLS-capable scale interface or replacement: not offered by the vendor today, high cost; (b) TLS gateway (e.g. stunnel) on an OT edge device: future option; (c) network isolation + allow-list + read-only design with an approved exception; (d) OPC UA SignAndEncrypt on checkweighers.

### Decision

SQL option (a) is mandatory before production (code default already changed; DBA certificate task).  
Devices: option (c) with a time-bound security exception (reviewed yearly or when devices are replaced), plus option (d) enabled per checkweigher once the vendor confirms secure mode.

## ADR-003 — Credentials exposed in a public GitHub repository (ACR-003)

- **Concern category:** Security Architecture
- **Decision date:** 2026-12-04

### Concern(s) addressed

Done in code: removed the .env file with SQL credentials, the default passwords in main.py and README, the SQL login password in init.sql (now a sqlcmd variable with CHECK_POLICY=ON), the seeded history-edit password (migration v4) and the password hard-coded in the web pages; PM2 log files removed from Git. .gitignore blocks .env*, keys/certificates and logs; .env.example holds placeholders only. Secrets are loaded from a file outside the repository (AW_ENV_FILE, NTFS ACL: service account + administrators), sourced from the approved secret store.  
Done 2026-12-04: .env and all four exposed password values purged from the full Git history of every branch (git filter-repo) and force-pushed; verified 0 matches in any Git object; current code unchanged.  
Open actions: (1) DBA rotates both SQL logins (AUTO_WEIGHT, WGTCHR), treated as compromised; (2) make the repository private / move it to the Thai Union GitHub organization; (3) ask GitHub Support to remove cached copies of the old commits; (4) turn on secret scanning.

### Options considered

(a) Delete the secrets in a new commit only: rejected (still visible in history).  
(b) Rotate credentials + rewrite Git history + make the repository private: selected (rotation is the primary control because a public repository may already have been cloned).  
Secret storage: (i) Thai Union-approved vault (e.g. Azure Key Vault) as the source of truth, deployed to an ACL-protected file on the server; (ii) Windows machine environment variables: alternative.

### Decision

Option (b) with storage option (i).  
All exposed credentials are rotated, removed from the entire Git history and kept only in the approved secret store and the ACL-protected server file. Repository made private; secret scanning prevents recurrence. History purge completed 2026-12-04; ARB will be sent the evidence once credential rotation is complete.

## ADR-004 — Direct access to backend API port 8000 (ACR-004)

- **Concern category:** Security Architecture
- **Decision date:** 2026-12-04

### Concern(s) addressed

1. The backend API listens on 127.0.0.1:8000 only (default), so other hosts cannot reach it (verified: connection refused from a non-loopback address). CORS removed.  
2. Every backend request must carry an HMAC-SHA256 signature from the frontend (shared secret, 60-second validity, bound to method + path); direct or forged calls get 401. Identity headers sent by browsers are not forwarded.  
3. A Windows Firewall rule blocks inbound TCP 8000 (deploy/windows-firewall.ps1).  
4. Users reach the system only through the HTTPS frontend (or the approved reverse proxy). Shown in the updated C4 diagram.

### Options considered

(a) Loopback binding + signed frontend-to-backend requests + host firewall (defence in depth).  
(b) Firewall rule only: rejected as the sole control (configuration drift).  
(c) Mutual TLS between frontend and backend: not needed while both run on the same host; revisit if they are split.  
(d) Merge frontend and backend into one process: larger change, deferred.

### Decision

Option (a). Port 8000 is reachable only locally by the approved frontend. If the frontend and backend are ever placed on separate hosts, the firewall must allow only the frontend/proxy IP and the signed-request control stays mandatory.
