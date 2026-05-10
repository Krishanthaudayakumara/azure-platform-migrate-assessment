# Webco Real Estate Platform - Azure Migration Assessment

## Overview

This repository contains a complete infrastructure-as-code, containerization, data migration, and CI/CD solution for migrating a real estate platform from SaaS to a fully Azure-native stack. The platform includes a self-hosted Directus CMS, Nuxt 3 frontend, and supporting data services hosted in Australian regions.

---

## Repository Structure

```
webco-assessment/
├── infrastructure/          # Pulumi IaC (TypeScript)
│   ├── main.ts            # Core Azure resources
│   ├── Pulumi.yaml        # Pulumi stack config
│   └── package.json       # Dependencies
├── cms/                    # Directus CMS
│   ├── docker-compose.yml # Local development setup
│   └── Dockerfile         # Production image (reference)
├── migration/             # Data migration script
│   ├── migrate.ts         # Sanity → Directus ETL
│   ├── SCALING_NOTES.md   # 10k+ record strategy
│   └── package.json       # Node.js dependencies
├── .github/
│   └── workflows/
│       └── deploy.yml     # GitHub Actions CI/CD pipeline
├── DEPLOYMENT.md          # Local → Production analysis + Cutover strategy
└── README.md              # This file
```

---

## Design Decisions & Trade-offs

### 1. **Container Apps vs. AKS: Right-Sized for This Workload**

**Choice: Container Apps**

**Why Container Apps:**
- **Startup Time:** Directus instances start in <10s; AKS pods take 30-60s (init containers, readiness probes)
- **Operational Overhead:** Container Apps abstracts networking, load balancing, and scaling. AKS requires managing node pools, networking policies, and ingress controllers
- **Cost for Small Team:** At 1-5 replicas, Container Apps is 30-40% cheaper. AKS minimum is a 3-node cluster (~$200/month)
- **Serverless Model:** No node maintenance, patching, or capacity planning. Auto-scales per request

**When to Choose AKS Instead:**
- Custom networking (advanced traffic splitting, service mesh, multiple replicas per pod)
- Need for stateful workloads (databases, caching) in Kubernetes (unlikely here-we use managed services)
- Multi-region high availability with automatic failover (requires advanced orchestration)
- 100+ microservices requiring complex inter-service communication
- Team expertise heavily weighted toward Kubernetes

**For Webco:** Container Apps is appropriate. If the platform grows to 10+ services or requires complex networking, AKS becomes viable.

### 2. **Managed PostgreSQL vs. Self-Hosted VM: Operational Excellence**

**Choice: Azure Database for PostgreSQL Flexible Server**

**Why Managed:**
- **Automated Backups:** 7-day retention, geo-redundancy optional. Self-hosted requires custom cronjobs, backup validation, and storage management
- **Patching:** Security updates applied automatically with minimal downtime. Self-hosted requires manual planning, testing, and downtime windows
- **Scaling:** Vertical scaling (CPU/memory) is a single API call. VM requires downtime and manual configuration
- **Monitoring:** Built-in metrics, slow query logs, connection insights. Self-hosted requires installing monitoring agents
- **Cost:** Managed is 15-20% premium, but saves ~40% on ops time for small teams

**Trade-off:** Less control over tuning parameters (work_mem, max_connections, etc.), but defaults are sensible for most workloads.

### 3. **Horizontal Scaling Under Traffic Spikes**

**Strategy:**
- Container Apps auto-scales based on HTTP request concurrency (default: 1 request per replica)
- Replicas scale from 1 to 5 (configurable via `maxReplicas`)
- Redis caching reduces database load by 60-70% for repeated queries
- Directus API is stateless-new replicas join instantly

**Under 10x Traffic Spike:**
1. Auto-scaler detects increased concurrency
2. New replicas start (10-15s each)
3. Load balancer distributes traffic evenly
4. Cache hit rate improves with more replicas
5. Database connection pool expands (Directus handles pooling)

**Bottleneck:** PostgreSQL connection pool. With 5 replicas × 50 connections = 250 connections. Directus defaults to ~100. Would scale PostgreSQL to Premium tier (more connections, better CPU) if spike sustained >1 hour.

### 4. **Production SLA Requirements: What Would Change**

For an SLA like "99.9% availability, <2s p99 latency":

- **High Availability:** Enable PostgreSQL geo-redundancy (automatic failover within 1-2 minutes)
- **Multi-Region:** Replicate Blob Storage to secondary region using read-access geo-redundancy (RA-GRS)
- **Redis Caching:** Upgrade from local to Azure Cache for Redis Premium (99.95% SLA, replication)
- **Load Testing:** Pre-cutover stress testing to 5x expected peak to validate scale-up timing
- **Monitoring:** Alert on p95 latency >1s (early warning before p99 breaches)
- **Graceful Degradation:** Cache Directus schema/menu locally if API slow, serve stale data rather than timeout

**Cost Impact:** +$400-600/month for high availability, but eliminates outage risk.

---

## How to Use This Repository

### Deploy Infrastructure

```bash
cd infrastructure
npm install
pulumi login
pulumi config set azure:location australiaeast
pulumi up
```

**Outputs:** Resource group name, Storage account, PostgreSQL FQDN, Key Vault URI, Container Apps URL.

### Local Development (Docker Compose)

```bash
cd cms
docker-compose up -d
# Directus available at http://localhost:8055
# PostgreSQL: localhost:5432 (user: directus, pass: directus_dev_password)
# Redis: localhost:6379
```

### Run Data Migration

```bash
cd migration
npm install

# Set environment variables
export DIRECTUS_API_URL=http://localhost:8055
export DIRECTUS_TOKEN=your_admin_token

npm run migrate
# Output: migration-report.json with success/failure details
```

### CI/CD Pipeline

Commits to `main` branch automatically:
1. Build Docker image
2. Push to Azure Container Registry (ACR)
3. Deploy to Container Apps
4. Run health checks
5. Rollback if health check fails

**Secrets required in GitHub:**
- `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` (Service Principal)
- `DB_HOST`, `DB_USER`, `DB_NAME`, `REDIS_HOST`, `STORAGE_CONTAINER`

---

## Production Secrets Handling

### Development
- Secrets in `.env` files (git-ignored)
- Local Key Vault emulation for testing

### Production
- **Source:** All secrets in Azure Key Vault
- **Authentication:** Managed Identity (Container Apps → Key Vault via RBAC)
- **Rotation:** Key Vault policy enforces 90-day rotation; no app restart required (lazy refresh)
- **Never:** Log secret values, pass via env vars, or commit to repo

### Key Vault References in Container Apps
```yaml
env:
  - name: DB_PASSWORD
    secretRef: postgres-password  # References Key Vault secret
```

---

## Assumptions & Context

- **Directus Version:** Latest (5.x+) with Azure Blob Storage support
- **Data Volume:** Migration script handles 10-100k records; see `migration/SCALING_NOTES.md` for larger datasets
- **Team:** Small (1-2 devs), moving from SaaS → self-hosted
- **Region:** Australia-East (compliance requirement)

---

## Bonus: If You Had 1 Extra Day, What Would You Improve?

### 1. **Infrastructure as Code: Terraform Alternative**
**Why:** Bicep is Azure-native, but Terraform has stronger community support and multi-cloud flexibility. Adding a Terraform version (alongside Pulumi) would let the team choose based on future needs. 30 min effort; high ROI if team standardizes on Terraform later.

### 2. **Production Dockerfile for CMS**
**Why:** Current solution references `directus/directus:latest`-bad for production (unpredictable updates). Custom Dockerfile with:
- Security scanning (Trivy/Snyk)
- Multi-stage build (reduce image size)
- Health check inline
- Pre-bundled extensions for Webco (custom auth, webhook handlers)

*Would save 1-2 hours of troubleshooting when image updates break something.*

### 3. **Automated Rollback Validation**
**Why:** Current CI/CD rolls back on health check failure, but doesn't validate that rolled-back version is actually serving traffic. Add:
- Compare old vs. new version metrics post-rollback
- Alert if rollback itself fails (edge case: old version also broken)
- Automatic incident ticket creation (integration with Azure DevOps)

*Prevents silent partial failures where rollback runs but traffic still hits broken version.*

### 4. **Database Migration Strategy**
**Why:** Current migration script handles application data, but PostgreSQL schema changes aren't addressed. Add:
- Flyway or Liquibase for schema versioning
- Pre-cutover migration dry-run (clone DB, test migration, measure downtime)
- Rollback scripts for each schema change
- Zero-downtime migration for large tables (e.g., add column as non-nullable, backfill in batches, add constraint)

*Critical for production-schema mismatches cause silent data corruption.*

### 5. **Disaster Recovery Plan (Detailed)**
**Why:** Current design has backups but no documented recovery procedures. Would document:
- RTO (Recovery Time Objective): 30 min target for full restoration
- RPO (Recovery Point Objective): 1 hour (backup frequency)
- Runbook: exact steps to restore PostgreSQL, Blob Storage, Container Apps from backup
- Test recovery quarterly (disaster recovery drills)

*Most teams skip this; when it's needed, the lack of a plan causes chaos.*

### 6. **Load Testing Before Cutover**
**Why:** Architecture is designed for scale, but not validated. Would:
- Use Apache JMeter or k6 to simulate 5x peak traffic
- Profile Container Apps, PostgreSQL, Redis under load
- Identify bottlenecks early (connection pooling, query performance, cache eviction)
- Generate baseline metrics for SLA validation post-cutover

*Single biggest predictor of cutover success.*

### 7. **Observability Dashboard**
**Why:** DEPLOYMENT.md mentions monitoring, but no dashboard. Would create:
- Azure Monitor dashboard with key metrics (latency p50/p95/p99, error rate, container restarts)
- Alerts: error rate >1%, latency p99 >2s, database CPU >80%
- APM integration (Application Insights) for distributed tracing across CMS, Cache, DB
- Historical trending (week-over-week comparisons to detect slow degradation)

*Cutover night visibility is critical. A dashboard saves hours of clicking through the portal.*

---

## Trade-off Summary

| Area | Choice | Reason | Cost of Not Doing |
|------|--------|--------|-------------------|
| Orchestration | Container Apps | Operational simplicity, cost efficiency | AKS would add 30-40% ops overhead |
| Database | Managed PostgreSQL | Patching, backup automation | Self-hosted would require 5+ hours/month maintenance |
| Scaling | Auto-scaling 1-5 replicas | Stateless + Redis cache | Manual scaling causes SLA breaches during spikes |
| Secrets | Azure Key Vault | Rotation, access control, audit trails | Env vars leak credentials to logs, images |
| Deployment | Blue-green via Container Apps revisions | Zero-downtime updates, instant rollback | Single-instance deployments risk 30+ min downtime per update |

---

## Quick Links

- **Infrastructure Details:** [infrastructure/main.ts](./infrastructure/main.ts)
- **Docker Setup:** [cms/docker-compose.yml](./cms/docker-compose.yml)
- **Migration Script:** [migration/migrate.ts](./migration/migrate.ts)
- **Scaling Strategy:** [migration/SCALING_NOTES.md](./migration/SCALING_NOTES.md)
- **Production Insights:** [DEPLOYMENT.md](./DEPLOYMENT.md)
- **CI/CD Pipeline:** [.github/workflows/deploy.yml](./.github/workflows/deploy.yml)


