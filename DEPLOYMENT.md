# Local to Production: Docker → Azure Container Apps

## What Changes When Moving to Production

### 1. Secrets Management: .env → Azure Key Vault
**Local:** Secrets hardcoded in docker-compose.yml (KEY, SECRET, DB_PASSWORD).
**Production:** All secrets retrieved from Azure Key Vault at runtime. Container Apps integrates Key Vault through managed identity - no credentials in image or env files. This prevents accidental commits and enables rotation without redeployment.

### 2. Persistent Storage: Local Volumes → Azure Blob Storage
**Local:** `docker-compose` uses local named volumes (directus_uploads). Works fine on single host.
**Production:** Local volumes don't exist on Container Apps - each container is ephemeral and can restart anywhere. Replace with Azure Blob Storage. Directus already supports Azure storage backend. Configuration: `STORAGE_LOCATIONS=azure` with SAS tokens in Key Vault for signed access.

### 3. Stateless Containers Requirement
**Local:** Directus image is stateful (extensions, uploads stored on disk). This works in docker-compose.
**Production:** Container Apps can terminate and restart replicas at any time for updates or scaling. **All state must be external:** database (PostgreSQL), cache (Redis), files (Blob Storage). Any in-container state is lost. Extension management must happen through API or pre-built custom images.

### 4. Health Checks & Readiness
**Local:** Simple curl-based health check sufficient.
**Production:** Must distinguish between liveness (is container alive?) and readiness (can it handle traffic?). Container Apps uses both: liveness detects crashed processes; readiness prevents routing during startup/migrations. Add database connectivity check in readiness probe, not just HTTP 200.

### 5. Network Isolation
**Local:** Redis/PostgreSQL on same bridge network, no auth required.
**Production:** Private endpoints + Virtual Network integration. PostgreSQL on private subnet, not exposed to internet. Redis should use private connection with authentication. All inter-service communication over private IPs. Secrets use managed identity, not connection strings in env vars.

### 6. Scaling & Load Balancing
**Local:** Single container, no scaling.
**Production:** Container Apps auto-scales (1-5 replicas by default). Must ensure statelessness. Session state goes to Redis, not memory. Database connections use pooling (Directus does this). Ensure schema migrations run once at deployment, not per-container startup.

### 7. Deployment & Image Management
**Local:** Pull from Docker Hub on-demand.
**Production:** Use private Azure Container Registry (ACR). Images built in CI/CD, scanned for vulnerabilities, tagged with commit SHA. No pulling "latest" tag in production - use immutable image digests.

### 8. Environment & Logs
**Local:** Logs to stdout/stderr visible in docker-compose logs.
**Production:** Aggregate logs to Azure Monitor/Log Analytics. Set DEBUG=false, use structured JSON logging. Monitor container app metrics (CPU, memory, request latency) to trigger alerts and auto-scaling.

**Key Insight:** The core difference is that local assumes a persistent single host, while production assumes distributed, ephemeral infrastructure. Move state out; make containers disposable.

---

## DNS Cutover Risk & Mitigation Strategy

### The Biggest Risk: Cascading Failures During DNS Propagation

**The Problem:** When you update DNS to point the domain to the new Azure platform, traffic shifts gradually across the globe. For ~30 minutes, some users hit the new stack while others hit the old. If the new platform fails or is slower, users see broken experiences, and you cannot easily roll back-DNS is distributed and cannot be instantly reverted everywhere.

**Why it's dangerous:** During this window, if PostgreSQL is slow, Blob Storage is unavailable, or API endpoints return 5xx errors, users in regions that already switched are stuck. The old platform may have cleaned up data, deleted replicas, or scaled down. You've already paid for the cutover marketing-losing customers here is costly.

### Mitigation Strategy

**1. TTL Reduction (1 week before cutover)**
- Lower DNS TTL from 3600s to 300s (5 minutes)
- Allows fast rollback without propagation delays
- Cost: Minor increase in DNS queries, negligible
- Start this 1 week prior so caches refresh naturally

**2. Pre-launch Validation (24 hours before cutover)**
- Run smoke tests from every region (us-east, eu-west, ap-southeast)
- Hit APIs with realistic traffic patterns
- Verify database response times under load
- Check Blob Storage SAS token expiry and permissions
- Validate cache coherency (Redis consistency)
- **If any metric exceeds SLA baseline, delay cutover by 24 hours**

**3. Traffic Switching Order (Controlled, not Big Bang)**
- **Phase 1 (Hour 0-1):** Update DNS, monitor old+new platforms side-by-side
- **Phase 2 (Hour 1-2):** If all metrics green, reduce old platform scale to 50%
- **Phase 3 (Hour 2-4):** Further reduce old platform; monitor error rates closely
- **Phase 4 (Hour 4+):** Only decommission old platform after 24 hours of clean operation
- **If errors spike > 0.5%, instant DNS rollback and investigate**

**4. Rollback Trigger Criteria (Automatic alerts)**
- P99 latency > 2x baseline → investigate, don't panic
- Error rate > 1% for > 5 consecutive minutes → automatic rollback
- Database connection pool exhaustion → automatic scale-up, then rollback if doesn't recover
- Any 503 / 504 on critical path → rollback

**5. Observability During Cutover**
- Ship logs to Log Analytics in real-time; don't wait for batch
- Set up dashboard showing old vs. new platform side-by-side
- Monitor by geography (which regions are seeing the new platform)
- Have on-call team watching for first 4 hours, not sleeping

**6. Data Integrity Check Post-Cutover**
- After stabilization, verify:
  - No property listings lost or duplicated
  - User session continuity (token claims still valid)
  - Media asset URLs pointing to new Blob Storage
  - If anything is off, keep old platform running read-only for 48 hours

**Key Principle:** Treat cutover as a controlled, observable migration, not a flip. The biggest risk is moving too fast and losing visibility. Better to add an extra hour and be certain than save 15 minutes and cause an incident.
